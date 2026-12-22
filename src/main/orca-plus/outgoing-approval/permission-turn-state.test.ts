import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { permissionTurnState, withdrawPermissionTurn } from './permission-turn-state'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

/** A chat in the middle of a turn with the owner's answer in its queue. */
async function queuedAnswer(): Promise<{
  current: QueuedMessageTestRig
  turn: string
  id: string
}> {
  const current = await createQueuedMessageTestRig({ agent: 'claude', supportsTurnInterrupt: true })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const turn = await current.workingSend()
  await current.settleAccepted(turn, 'working')
  await providerTurn(current, turn, false)
  const { id, result } = current.send('Approved by owner', 'queue-if-active')
  expect(await result).toMatchObject({ ok: true, value: { queued: { state: 'waiting' } } })
  return { current, turn, id }
}

async function providerTurn(current: QueuedMessageTestRig, turn: string, failed: boolean) {
  await current.journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${turn}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${turn}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(turn),
      ...(failed
        ? { state: 'completed', completedAt: HOST_TEST_NOW, outcome: 'failure' }
        : { state: 'running' })
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

it('an answer behind a running turn is on its way', async () => {
  const { id } = await queuedAnswer()
  expect(await permissionTurnState(SESSION, id, 50)).toBe('waiting')
})

// Why: a paused queue keeps the message «waiting», so without this the card promised it forever.
it.each(['Stop', 'a failed turn'])(
  'an answer the queue holds after %s is held, and leaves the queue once',
  async (pause) => {
    const { current, turn, id } = await queuedAnswer()
    await (pause === 'Stop' ? current.stop() : providerTurn(current, turn, true))
    expect(await current.queuePause()).not.toBeNull()
    expect(await permissionTurnState(SESSION, id, 50)).toBe('held')
    expect(await withdrawPermissionTurn(SESSION, id)).toBe(true)
    expect(await permissionTurnState(SESSION, id, 5_000)).toBe('rejected')
    expect(await current.drafts()).toEqual([])
    // The new copy goes straight to the chat, not behind the same pause.
    const again = await current.send('Approved by owner', 'queue-if-active').result
    expect(again).toMatchObject({ ok: true, value: { submission: { dispatchState: 'pending' } } })
  }
)
