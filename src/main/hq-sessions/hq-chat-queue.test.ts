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
import { hqChatHold } from './hq-chat-queue'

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
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

/** What holds the chat: messages waiting, 0 for its turn or its subagents; undefined for nothing. */
const hold = async (): Promise<number | null | undefined> =>
  (await hqChatHold(HOST_TEST_SESSION, rig!.host))?.waiting

it('a message no turn took holds the chat, whoever sent it and whatever it carries', async () => {
  rig = await createQueuedMessageTestRig()
  const { queuedMessages } = (await rig.host.conversation(HOST_TEST_SESSION)).journal
  await rig.workingSend()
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
    expect(await hold(), card.messageId).toBe(0)
  }
  await queuedMessages.insert({ messageId: 'stopped', body: words })
  await queuedMessages.returnStopped(['stopped'])
  expect(await hold()).toBe(1)
})

it('its turn holds the chat before its status says so, and so do its subagents', async () => {
  rig = await createQueuedMessageTestRig()
  const { host } = rig
  expect(await hold()).toBeUndefined()
  const children = vi
    .spyOn(host.reads, 'readChildWork')
    .mockReturnValue([{ id: 'a', kind: 'agent', state: 'working', membership: 'live' }] as never)
  expect(await hold()).toBe(0)
  children.mockRestore()
  await rig.workingSend()
  vi.spyOn(host, 'readStatusSummary').mockReturnValue(undefined)
  expect(await hold()).toBe(0)
})

it('sees a message that was accepted a moment ago and is still being written', async () => {
  rig = await createQueuedMessageTestRig()
  const { queuedMessages } = (await rig.host.conversation(HOST_TEST_SESSION)).journal
  const written = queuedMessages.insert({ messageId: 'late', body: hostTestMessage('one more') })
  expect(await hold()).toBe(1)
  await written
})

it('holds a chat nobody could read, never one that did not start', async () => {
  rig = await createQueuedMessageTestRig()
  expect(await hqChatHold('never-started', rig.host)).toBeNull()
  expect(await hqChatHold(HOST_TEST_SESSION, null)).toMatchObject({ waiting: null })
})

it('holds a chat that does not answer, and does not wait for it for good', async () => {
  rig = await createQueuedMessageTestRig()
  vi.spyOn(rig.host, 'conversation').mockReturnValue(new Promise(() => {}))
  vi.useFakeTimers()
  try {
    const held = hold()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await held).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})
