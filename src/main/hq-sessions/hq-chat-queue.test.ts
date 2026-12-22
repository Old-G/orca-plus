// Custom build (hq-close-keeps-messages, T2c 22.12): whatever waits in a chat's own queue holds the chat open.
import { afterEach, expect, it } from 'vitest'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestMessage
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { hqQueueHold } from './hq-chat-queue'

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
  const hold = (): Promise<string | null> => hqQueueHold(HOST_TEST_SESSION, host)
  await rig.workingSend()
  expect(await hold()).toBeNull()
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
    expect(await hold(), card.messageId).toMatch(/^undelivered: /)
    await queuedMessages.withdraw([card.messageId])
    expect(await hold(), card.messageId).toBeNull()
  }
  await queuedMessages.insert({ messageId: 'stopped', body: words })
  await queuedMessages.returnStopped(['stopped'])
  expect(await hold()).toMatch(/^undelivered: /)
})

it('holds a chat whose queue nobody could read, never one that did not start', async () => {
  rig = await createQueuedMessageTestRig()
  expect(await hqQueueHold('never-started', rig.host)).toBeNull()
  expect(await hqQueueHold(HOST_TEST_SESSION, null)).toMatch(/^undelivered: /)
})
