import { afterEach, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { guardedNativeDelivery } from '../../hq-journal/hq-guarded-native-delivery'
import { takenTurn } from '../../hq-today/hq-taken-words'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_SESSION as CHAT,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { deliverAcceptedToNativeChat, hqChatSendDelivery } from './deliver-waiting-reply'

// Custom build (message-into-turn, owner 31.12): turns last for hours, and a message that waited for the
// end of one was read hours late. Asked of the real host: it decides what a chat at work does with a send.

const TURN = { provider: 'codex', threadId: THREAD, turnId: 'long', ordinal: 0 } as const
const QUESTION = { ...TURN, ordinal: 1 } as const
const LETTER =
  'Orca+ \u00b7 a message from thread chat/ann:\nStop the rollout, I found a mistake in it'
const EARLIER = 'Orca+ \u00b7 a message from thread chat/ben:\nThe build is green'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

function turn(current: QueuedMessageTestRig, state: 'running' | 'completed'): void {
  const body: AgentJournalItemBody =
    state === 'running'
      ? { kind: 'turn', turnId: 'long', state }
      : { kind: 'turn', turnId: 'long', state, completedAt: 1, outcome: 'success' }
  current
    .providerEvents()
    .appendItem(TURN, body, { turnScope: AGENT_JOURNAL_THREAD_SCOPE, lifecycle: true })
}

function question(current: QueuedMessageTestRig, answered: boolean): void {
  current.providerEvents().appendItem(
    QUESTION,
    {
      kind: 'approval',
      title: 'Run command?',
      detail: null,
      options: [{ id: 'yes', label: 'Allow' }],
      resolution: answered
        ? { state: 'resolved', selectedOptionId: 'yes', resolvedBy: 'client-1', resolvedAt: 1 }
        : { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(TURN) } }
  )
}

async function chatAtWork(agent?: 'claude'): Promise<QueuedMessageTestRig> {
  const current = await createQueuedMessageTestRig(agent ? { agent } : {})
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.host.tabs.setSessionTabVisibility(CHAT, true)
  await current.settleAccepted(await current.workingSend(), 'work')
  turn(current, 'running')
  await current.host.flushStreamedEvents(CHAT)
  await eventually(() => expect(current.host.readStatusSummary(CHAT)?.status).toBe('working'))
  return current
}

const heard = (current: QueuedMessageTestRig): string[] =>
  current.dispatch.mock.calls.flatMap(([{ body }]) =>
    body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  )
const working = (current: QueuedMessageTestRig) => current.host.readStatusSummary(CHAT)?.status

it.each(['claude', undefined] as const)(
  'a chat at work gets a message in the turn it runs (%s)',
  async (agent) => {
    const current = await chatAtWork(agent)
    expect(await hqChatSendDelivery(CHAT, LETTER)).toBe(true)
    await eventually(() => expect(heard(current)).toEqual(['work on this', LETTER]))
    expect(working(current)).toBe('working')
    expect(await current.drafts()).toEqual([])
  }
)

it('a chat that asks something gets the message once it is answered', async () => {
  const current = await chatAtWork('claude')
  question(current, false)
  await current.host.flushStreamedEvents(CHAT)
  expect(await hqChatSendDelivery(CHAT, LETTER)).toBe(true)
  expect(await current.drafts()).toMatchObject([{ state: 'waiting' }])
  expect(heard(current)).toEqual(['work on this'])

  question(current, true)
  await current.host.flushStreamedEvents(CHAT)
  await eventually(() => expect(heard(current)).toEqual(['work on this', LETTER]))
  expect(working(current)).toBe('working')
})

it.each([
  ['a text without our head, which would cut the step', 'Stop the rollout', 'inject'],
  ['a message to an agent that takes input only by stopping its answer', EARLIER, 'queue']
] as const)('%s waits for the end of the turn', async (_case, text, steering) => {
  const current = await chatAtWork('claude')
  current.adapter.steeringMode = () => steering
  expect(await hqChatSendDelivery(CHAT, text)).toBe(true)
  // A later message goes in, so the queue was looked through and this one was left where it is.
  current.adapter.steeringMode = () => 'inject'
  expect(await hqChatSendDelivery(CHAT, LETTER)).toBe(true)
  await eventually(() => expect(heard(current)).toEqual(['work on this', LETTER]))
  expect(await current.drafts()).toMatchObject([{ state: 'waiting' }])

  await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'letter')
  turn(current, 'completed')
  await current.host.flushStreamedEvents(CHAT)
  await eventually(() => expect(heard(current)).toEqual(['work on this', LETTER, text]))
})

it('reports for a Lead at work still come together, when its turn ends', async () => {
  const current = await chatAtWork('claude')
  const { deliver } = guardedNativeDelivery('hq-chat-send')
  expect(await deliver(CHAT, 'Two reports', hostTestOperationId(), () => {})).toMatchObject({
    kind: 'queued'
  })
  expect(await current.drafts()).toMatchObject([{ state: 'waiting' }])
  expect(heard(current)).toEqual(['work on this'])

  turn(current, 'completed')
  await current.host.flushStreamedEvents(CHAT)
  await eventually(() => expect(heard(current)).toEqual(['work on this', 'Two reports']))
})

it('a message taken in the running turn counts as taken, and as it was sent', async () => {
  const current = await chatAtWork('claude')
  const operation = hostTestOperationId()
  const delivered = deliverAcceptedToNativeChat(CHAT, LETTER, 'hq-router', operation)
  await eventually(() => expect(heard(current)).toEqual(['work on this', LETTER]))
  const { clientMessageId } = current.dispatch.mock.calls.at(-1)![0]
  await current.settleAccepted(clientMessageId, 'letter')

  expect(await delivered).toBe(true)
  expect(await takenTurn(CHAT, operation)).toEqual({ edited: null })
})

it('a message sent before the update, behind the turn, is still known as it was sent', async () => {
  const current = await chatAtWork('claude')
  const { id, result } = current.send(LETTER, 'queue-if-active', { internal: true })
  expect(await result).toMatchObject({ ok: true, value: { queued: { state: 'waiting' } } })
  turn(current, 'completed')
  await current.host.flushStreamedEvents(CHAT)
  await eventually(() => expect(heard(current)).toEqual(['work on this', LETTER]))
  await current.settleAccepted(await current.handoffId(id), 'letter')

  expect(await takenTurn(CHAT, id)).toEqual({ edited: null })
})
