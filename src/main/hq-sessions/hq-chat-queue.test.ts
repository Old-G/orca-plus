// Custom build (hq-close-keeps-messages, T2c 22.12): whatever waits in a chat's own queue holds the chat open.
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestMessage
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { hqQueueHold, hqTurnRuns } from './hq-chat-queue'

const IMAGE = { type: 'image-ref', path: '/private-fixture/shot.png' } as const
const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [
    {
      party: { address: 'term_worker', terminalHandle: 'term_worker', orcaSessionId: null },
      name: 'another agent'
    }
  ],
  orchestration: { message: 'mail-notice', mailbox: 'term_bot', dispatchId: null, messages: [] }
}

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

it('a message no turn took holds the chat, whoever sent it and whatever it carries', async () => {
  rig = await createQueuedMessageTestRig()
  const { host } = rig
  const { queuedMessages } = (await host.conversation(HOST_TEST_SESSION)).journal
  const hold = async (): Promise<number | null | undefined> =>
    (await hqQueueHold(HOST_TEST_SESSION, host))?.waiting
  expect(await hqTurnRuns(HOST_TEST_SESSION, host)).toBe(false)
  await rig.workingSend()
  expect(await hqTurnRuns(HOST_TEST_SESSION, host)).toBe(true)
  // The journal has a turn a moment before the chat's status says so.
  const status = vi.spyOn(host, 'readStatusSummary').mockReturnValue(null)
  expect(await hqTurnRuns(HOST_TEST_SESSION, host)).toBe(true)
  status.mockRestore()
  expect(await hold()).toBeUndefined()
  const words = hostTestMessage('look at this')
  const waiting = [
    { messageId: 'typed', body: words },
    { messageId: 'sent', body: words, unattended: true },
    { messageId: 'shot', body: { ...words, blocks: [...words.blocks, IMAGE] }, unattended: true },
    { messageId: 'mail', body: { ...words, from: MAIL }, unattended: true },
    { messageId: 'paused', body: words, holdReason: 'send_failed' as const }
  ]
  for (const card of waiting) {
    await queuedMessages.insert(card)
    expect(await hold(), card.messageId).toBe(1)
    await queuedMessages.withdraw([card.messageId])
    expect(await hold(), card.messageId).toBeUndefined()
  }
  await queuedMessages.insert({ messageId: 'stopped', body: words })
  await queuedMessages.returnStopped(['stopped'])
  expect(await hold()).toBe(1)
})

it('holds a chat whose queue nobody could read, never one that did not start', async () => {
  rig = await createQueuedMessageTestRig()
  expect(await hqQueueHold('never-started', rig.host)).toBeNull()
  expect(await hqQueueHold(HOST_TEST_SESSION, null)).toMatchObject({ waiting: null })
})

it('holds a chat whose queue does not answer, and does not wait for it for good', async () => {
  rig = await createQueuedMessageTestRig()
  vi.spyOn(rig.host, 'conversation').mockReturnValue(new Promise(() => {}))
  vi.useFakeTimers()
  try {
    const hold = hqQueueHold(HOST_TEST_SESSION, rig.host)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await hold).toMatchObject({ waiting: null })
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})
