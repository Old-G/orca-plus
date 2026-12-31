import { afterEach, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { guardedNativeDelivery } from '../../hq-journal/hq-guarded-native-delivery'
import type { HqIntake } from '../../../shared/hq-slack-intake'
import { runIntakeTurn } from '../../hq-today/hq-intake-turn'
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
import { sendAgentTurn } from '../../runtime/orchestration/turn-delivery/send-agent-turn'
import { bindChatRoleLookup } from '../chat-roles/chat-role-env'
import { PulseCore } from '../pulse/pulse-core'
import { intakeTurns } from '../pulse/pulse-intake-turns'
import {
  deliverAcceptedToNativeChat,
  deliverCorrection,
  deliverToNativeChat,
  hqChatSendDelivery,
  submitNativeTurn
} from './deliver-waiting-reply'

// Custom build (message-into-turn, owner 31.12): turns last for hours, and a message that waited for the
// end of one was read hours late. Asked of the real host: it decides what a chat at work does with a send.

const TURN = { provider: 'codex', threadId: THREAD, turnId: 'long', ordinal: 0 } as const
const QUESTION = { ...TURN, ordinal: 1 } as const
const LETTER =
  'Orca+ \u00b7 a message from thread chat/ann:\nStop the rollout, I found a mistake in it'
const EARLIER = 'Orca+ \u00b7 a message from thread chat/ben:\nThe build is green'

const CARD: HqIntake = {
  channel: 'DANN01',
  ts: '1',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'UANN',
  venue: 'dm',
  at: 2000,
  text: 'Ready',
  links: [],
  files: [],
  permalink: null,
  via: 'mention',
  directRequest: true,
  project: null,
  repoId: null,
  summary: 'Choose a chat'
}

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  bindChatRoleLookup(null)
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

it('a chat at work gets a message in the turn it runs', async () => {
  const current = await chatAtWork('claude')
  expect(await hqChatSendDelivery(CHAT, LETTER)).toBe(true)
  await eventually(() => expect(heard(current)).toEqual(['work on this', LETTER]))
  expect(working(current)).toBe('working')
  expect(await current.drafts()).toEqual([])
})

it('messages are read in the order they were sent, one step after another', async () => {
  const current = await chatAtWork('claude')
  expect(await hqChatSendDelivery(CHAT, EARLIER)).toBe(true)
  expect(await hqChatSendDelivery(CHAT, LETTER)).toBe(true)
  await eventually(() => expect(heard(current)).toEqual(['work on this', EARLIER]))
  await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'earlier')
  await eventually(() => expect(heard(current)).toEqual(['work on this', EARLIER, LETTER]))
})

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

it('a text without our head, which would cut the step, waits for the end of the turn', async () => {
  const current = await chatAtWork('claude')
  expect(await hqChatSendDelivery(CHAT, 'Stop the rollout')).toBe(true)
  // A later message goes in, so the queue was looked through and this one was left where it is.
  expect(await hqChatSendDelivery(CHAT, LETTER)).toBe(true)
  await eventually(() => expect(heard(current)).toEqual(['work on this', LETTER]))
  expect(await current.drafts()).toMatchObject([{ state: 'waiting' }])

  await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'letter')
  turn(current, 'completed')
  await current.host.flushStreamedEvents(CHAT)
  await eventually(() =>
    expect(heard(current)).toEqual(['work on this', LETTER, 'Stop the rollout'])
  )
})

it('a chat of another agent, which may stop its answer to listen, gets a message after the turn', async () => {
  const current = await chatAtWork()
  expect(await hqChatSendDelivery(CHAT, LETTER)).toBe(true)
  // The person's own steer goes in, so the queue was looked through and the message was left where it is.
  expect(await current.send('typed by the person').result).toMatchObject({ ok: true })
  await eventually(() => expect(heard(current)).toEqual(['work on this', 'typed by the person']))
  expect(await current.drafts()).toMatchObject([{ state: 'waiting' }])
})

it('a retry of a message admitted before the update goes as the first try did, and the host answers it', async () => {
  const current = await chatAtWork('claude')
  const operationId = hostTestOperationId()
  const first = await sendAgentTurn({
    kind: 'structured-session',
    host: current.host,
    sessionId: CHAT,
    callerKey: `trusted-local:hq-chat-send:${CHAT}`,
    turn: {
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: LETTER }] },
      operationId,
      expectedRuntimeFence: 1,
      delivery: 'queue'
    }
  })
  expect(first).toMatchObject({ kind: 'queued', queued: { state: 'waiting' } })
  expect(await submitNativeTurn(CHAT, LETTER, 'hq-chat-send', operationId)).toMatchObject(first)
  expect(await current.drafts()).toHaveLength(1)
})

it("the owner's press on a card joins the turn; the router's own send and its cancel wait, in order", async () => {
  const current = await chatAtWork('claude')
  const core = new PulseCore(':memory:')
  const press = (ts: string, prompt: string, owner: boolean) =>
    runIntakeTurn(
      intakeTurns(() => core),
      { card: { ...CARD, ts }, scope: 'work', owner, target: CHAT, prompt, validate: () => {} }
    )
  try {
    const guess = 'Orca+ \u00b7 the router sent this to you by itself'
    const cancel = 'Orca+ \u00b7 CANCELLED: do not carry it out'
    expect(await press('1', guess, false)).toMatchObject({ state: 'pending' })
    expect(await deliverToNativeChat(CHAT, cancel, 'hq-router')).toBe(true)
    expect(await press('2', LETTER, true)).toMatchObject({ state: 'pending' })

    await eventually(() => expect(heard(current)).toEqual(['work on this', LETTER]))
    const { journal } = await current.host.conversation(CHAT)
    const waiting = (await journal.queuedMessages.list()).map(({ body }) => body.blocks[0])
    expect(waiting).toMatchObject([{ text: guess }, { text: cancel }])
  } finally {
    core.close()
  }
})

it('an «ignore it» follows its message into the turn, or stays behind one kept for the end', async () => {
  const ignore = 'Orca+ \u00b7 ignore the message the router sent you'
  const current = await chatAtWork('claude')
  question(current, false)
  await current.host.flushStreamedEvents(CHAT)
  expect(await hqChatSendDelivery(CHAT, LETTER)).toBe(true)
  expect(await deliverCorrection(CHAT, ignore)).toBe(true)
  question(current, true)
  await current.host.flushStreamedEvents(CHAT)
  await eventually(() => expect(heard(current)).toEqual(['work on this', LETTER]))
  await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'letter')
  await eventually(() => expect(heard(current)).toEqual(['work on this', LETTER, ignore]))
  await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'ignore')

  expect(await deliverToNativeChat(CHAT, EARLIER, 'hq-router')).toBe(true)
  expect(await deliverCorrection(CHAT, ignore)).toBe(true)
  expect(await hqChatSendDelivery(CHAT, LETTER)).toBe(true)
  await eventually(() => expect(heard(current)).toHaveLength(4))
  const { journal } = await current.host.conversation(CHAT)
  const kept = (await journal.queuedMessages.list()).map(({ body }) => body.blocks[0])
  expect(kept).toMatchObject([{ text: EARLIER }, { text: ignore }])
})

it('a Lead gets messages after its turn, in the order they came: its reports come in batches', async () => {
  bindChatRoleLookup(() => 'lead')
  const current = await chatAtWork('claude')
  expect(await hqChatSendDelivery(CHAT, LETTER)).toBe(true)
  expect(await current.send('typed by the person').result).toMatchObject({ ok: true })
  await eventually(() => expect(heard(current)).toEqual(['work on this', 'typed by the person']))
  expect(await current.drafts()).toMatchObject([{ state: 'waiting' }])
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
  const delivered = deliverAcceptedToNativeChat(CHAT, LETTER, 'hq-chat-send', operation)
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
