// Custom build (hq-close-keeps-messages, T2c 22.12): a closing chat's live queue — which messages may go on in
// a letter, and that only the named ones leave it.
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import { readTestJournalItems } from '../native-chat/agent-session-journal/journal-observation.test-support'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { hqChatQueue } from './hq-chat-queue'

const NEXT = '22222222-2222-4222-8222-222222222222'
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

describe('the live queue of a closing chat', () => {
  let rig: QueuedMessageTestRig | undefined
  afterEach(async () => {
    await rig?.dispose()
    rig = undefined
  })

  /** A chat with a turn running, so all that comes waits: the owner's words, another chat's, a file, mail. */
  async function setup() {
    rig = await createQueuedMessageTestRig()
    const { host } = rig
    expect(
      await host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId: NEXT,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          providerHandle: { kind: 'codex', threadId: 'thread-next' }
        })
      )
    ).toMatchObject({ ok: true })
    await rig.workingSend()
    const typed = rig.send('typed by the owner', 'queue-if-active')
    await typed.result
    const sent = rig.send('Ann: the key is in place', 'queue-if-active', { internal: true })
    await sent.result
    const { queuedMessages } = (await host.conversation(HOST_TEST_SESSION)).journal
    const shot = hostTestMessage('look at this')
    await queuedMessages.insert({
      messageId: 'shot',
      body: { ...shot, blocks: [...shot.blocks, IMAGE] },
      unattended: true
    })
    await queuedMessages.insert({
      messageId: 'mail',
      body: { ...hostTestMessage('mail'), from: MAIL },
      unattended: true
    })
    return {
      queue: hqChatQueue(
        () => host,
        async () => {}
      ),
      typed: typed.id,
      sent: sent.id
    }
  }

  it('reads what no turn took, and lets only another chat’s plain words go on in a letter', async () => {
    const { queue, typed, sent } = await setup()
    expect(await queue.undelivered(HOST_TEST_SESSION)).toEqual([
      { id: typed, text: 'typed by the owner', relayable: false },
      { id: sent, text: 'Ann: the key is in place', relayable: true },
      { id: 'shot', text: 'look at this', relayable: false },
      { id: 'mail', text: 'mail', relayable: false }
    ])
  })

  it('moves the named messages into the other chat, in order, and leaves the rest', async () => {
    const { queue, typed, sent } = await setup()
    await queue.move(HOST_TEST_SESSION, NEXT, new Set([typed, sent, 'mail']))
    expect((await queue.undelivered(HOST_TEST_SESSION)).map(({ id }) => id)).toEqual([
      'shot',
      'mail'
    ])
    const { journal } = await rig!.host.conversation(NEXT)
    const taken = (await readTestJournalItems(journal)).flatMap(({ body }) =>
      body.kind === 'message' && body.role === 'user' ? body.blocks : []
    )
    const texts = taken.flatMap((block) => (block.type === 'text' ? [block.text] : []))
    const waiting = (await queue.undelivered(NEXT)).map(({ text }) => text)
    expect([...texts, ...waiting]).toEqual(['typed by the owner', 'Ann: the key is in place'])
  })

  it('withdraws only the named messages, never one somebody is editing', async () => {
    const { queue, typed, sent } = await setup()
    const { queuedMessages } = (await rig!.host.conversation(HOST_TEST_SESSION)).journal
    const card = await queuedMessages.get('shot')
    await queuedMessages.editLeases.acquire(
      { callerKey: 'phone', editId: 'edit-1' },
      { messageId: 'shot', fingerprint: card!.fingerprint }
    )
    await queue.withdraw(
      HOST_TEST_SESSION,
      (await queue.undelivered(HOST_TEST_SESSION)).filter(({ id }) => id === sent || id === 'shot')
    )
    expect((await queue.undelivered(HOST_TEST_SESSION)).map(({ id }) => id)).toEqual([
      typed,
      'shot',
      'mail'
    ])
  })

  it('leaves words the owner rewrote after the letter went out: they are his now', async () => {
    const { queue, sent } = await setup()
    const { queuedMessages } = (await rig!.host.conversation(HOST_TEST_SESSION)).journal
    const inLetter = (await queue.undelivered(HOST_TEST_SESSION)).filter(({ id }) => id === sent)
    const card = await queuedMessages.get(sent)
    expect(
      await queuedMessages.update({
        messageId: sent,
        expectedBodyFingerprint: card!.fingerprint,
        text: 'the key has expired',
        typedBy: { by: 'host' }
      })
    ).toMatchObject({ status: 'updated' })
    await queue.withdraw(HOST_TEST_SESSION, inLetter)
    expect((await queue.undelivered(HOST_TEST_SESSION)).filter(({ id }) => id === sent)).toEqual([
      { id: sent, text: 'the key has expired', relayable: false }
    ])
  })

  it('never drops a message on its way back to a chat it already left', async () => {
    const { queue } = await setup()
    const { queuedMessages } = (await rig!.host.conversation(HOST_TEST_SESSION)).journal
    await queuedMessages.insert({
      messageId: 'paused',
      body: hostTestMessage('read me'),
      holdReason: 'send_failed',
      unattended: true
    })
    const paused = new Set(['paused'])
    await queue.move(HOST_TEST_SESSION, NEXT, paused)
    await queue.move(NEXT, HOST_TEST_SESSION, paused)
    const left = [
      ...(await queue.undelivered(HOST_TEST_SESSION)),
      ...(await queue.undelivered(NEXT))
    ].filter(({ id }) => paused.has(id))
    expect(left).toEqual([{ id: 'paused', text: 'read me', relayable: true }])
  })

  it('leaves a closed chat closed after its queue was handed on', async () => {
    const { queue, sent } = await setup()
    const { host } = rig!
    const { queuedMessages } = (await host.conversation(HOST_TEST_SESSION)).journal
    const rest = (await queue.undelivered(HOST_TEST_SESSION)).map(({ id }) => id)
    await queuedMessages.withdraw(rest.filter((id) => id !== sent && id !== 'shot'))
    await host.close(HOST_TEST_SESSION, 'user-close')
    expect(host.hasSession(HOST_TEST_SESSION)).toBe(false)
    const [moved, notice] = await queue.undelivered(HOST_TEST_SESSION)
    expect([moved.id, notice.id]).toEqual([sent, 'shot'])
    await queue.move(HOST_TEST_SESSION, NEXT, new Set([moved.id]))
    await queue.withdraw(HOST_TEST_SESSION, [notice])
    expect(host.hasSession(HOST_TEST_SESSION)).toBe(false)
    expect(await queue.undelivered(HOST_TEST_SESSION)).toEqual([])
    expect(host.hasSession(HOST_TEST_SESSION)).toBe(false)
  })

  it('has nothing for a terminal chat, and cannot tell while native chats are not running', async () => {
    const { queue } = await setup()
    expect(await queue.undelivered('a-terminal-chat')).toEqual([])
    await expect(
      hqChatQueue(
        () => null,
        async () => {}
      ).undelivered(HOST_TEST_SESSION)
    ).rejects.toThrow('not running')
  })
})
