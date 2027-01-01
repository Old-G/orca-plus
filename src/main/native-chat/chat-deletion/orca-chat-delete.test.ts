import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD
} from '../agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { deleteOrcaChat, deleteOrcaChatIfStill } from './orca-chat-delete'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
})

const deletingRuntime = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members; it finds no orchestration db.
  ({
    // Only the host's list holds the chat here.
    parts: {
      bots: { records: { list: () => [] } },
      events: { mobileNotifications: { reconcileStructuredQuestionAttention: () => {} } },
      orchestration: { getExistingOrchestrationDb: () => null },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} },
      chats: { chatTabPeople: () => [] },
      tabClose: { closeChatTabs: async () => ({ hostList: true }) }
    }
  }) as unknown as OrcaRuntimeService

const recordTurn = (state: 'running' | 'completed') =>
  rig!.providerEvents().appendItem(
    { provider: 'claude', sessionId: HOST_TEST_THREAD, uuid: 't1' },
    {
      kind: 'turn',
      turnId: 't1',
      state,
      ...(state === 'completed' ? { outcome: 'success' as const } : {})
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )

async function chatWithQueuedFollowUp(): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig()
  const { host, drafts, workingSend, settleAccepted, send } = rig
  setStructuredAgentSessionHost(host)
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await settleAccepted(await workingSend(), 't1')
  recordTurn('running')
  await host.flushStreamedEvents(SESSION)
  await send('queued follow-up', 'queue-if-active').result
  await eventually(async () => expect(await drafts()).toHaveLength(1))
  return rig
}

it('deletes a chat without ever sending its queued follow-ups', async () => {
  const { host, store, dispatch } = await chatWithQueuedFollowUp()

  expect(await deleteOrcaChat(deletingRuntime(), SESSION)).toEqual({ outcome: 'deleted' })

  expect(store.getRecord(SESSION)).toBeNull()
  expect(host.hasSession(SESSION)).toBe(false)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it.each(['the stop', 'the store'])(
  'keeps queued follow-ups paused when %s refuses the delete',
  async (refusedBy) => {
    const { host, store, drafts, queuePause, dispatch, closeSession } =
      await chatWithQueuedFollowUp()
    const queued = await drafts()
    if (refusedBy === 'the stop') {
      // The turn it waits behind ends as the stop fails, which would otherwise send it.
      closeSession.mockImplementationOnce(async () => {
        recordTurn('completed')
        await host.flushStreamedEvents(SESSION)
        return false
      })
    } else {
      vi.spyOn(store, 'forgetChat').mockResolvedValueOnce(false)
    }

    expect(await deleteOrcaChat(deletingRuntime(), SESSION)).toEqual({
      outcome: 'refused',
      reason: 'unavailable'
    })

    expect(await drafts()).toEqual(queued)
    expect(await queuePause()).not.toBeNull()
    expect(dispatch).toHaveBeenCalledTimes(1)
  }
)

it('an unattended delete leaves an open chat running and saved', async () => {
  const { host, store, drafts, queuePause, closeSession } = await chatWithQueuedFollowUp()
  const queued = await drafts()

  expect(await deleteOrcaChatIfStill(deletingRuntime(), SESSION, () => true)).toEqual({
    outcome: 'changed'
  })

  expect(closeSession).not.toHaveBeenCalled()
  expect(host.hasSession(SESSION)).toBe(true)
  expect(store.getRecord(SESSION)).not.toBeNull()
  expect(await drafts()).toEqual(queued)
  expect(await queuePause()).toBeNull()
})

it('an unattended delete touches nothing of a chat loaded just after it looked', async () => {
  const { host, queuePause, closeSession } = await chatWithQueuedFollowUp()
  vi.spyOn(host.tabs, 'isSessionTabVisible').mockReturnValue(false)
  vi.spyOn(host, 'hasSession').mockReturnValueOnce(false)

  expect(await deleteOrcaChatIfStill(deletingRuntime(), SESSION, () => true)).toEqual({
    outcome: 'changed'
  })

  expect(closeSession).not.toHaveBeenCalled()
  expect(await queuePause()).toBeNull()
})

it('an unattended delete gives up on a chat reopened before its commit, with no second try', async () => {
  const { host, store } = await chatWithQueuedFollowUp()
  vi.spyOn(host.tabs, 'isSessionTabVisible').mockReturnValue(false)
  // Closed when looked at, open as the delete takes the chat's lane, closed again after.
  vi.spyOn(host, 'hasSession')
    .mockReturnValue(false)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true)
  const forget = vi.spyOn(store, 'forgetChat').mockResolvedValue(true)

  expect(await deleteOrcaChatIfStill(deletingRuntime(), SESSION, () => true)).toEqual({
    outcome: 'changed'
  })

  expect(forget).not.toHaveBeenCalled()
})

it('an unattended delete asks again inside the lanes, right before the commit', async () => {
  const { host, store } = await chatWithQueuedFollowUp()
  vi.spyOn(host.tabs, 'isSessionTabVisible').mockReturnValue(false)
  vi.spyOn(host, 'hasSession').mockReturnValue(false)
  const forget = vi.spyOn(store, 'forgetChat').mockResolvedValue(true)
  const ifStill = vi
    .fn(() => true)
    .mockReturnValueOnce(true)
    .mockReturnValueOnce(false)

  expect(await deleteOrcaChatIfStill(deletingRuntime(), SESSION, ifStill)).toEqual({
    outcome: 'changed'
  })
  expect(forget).not.toHaveBeenCalled()

  expect(await deleteOrcaChatIfStill(deletingRuntime(), SESSION, ifStill)).toEqual({
    outcome: 'deleted'
  })
  expect(forget).toHaveBeenCalledTimes(1)
})
