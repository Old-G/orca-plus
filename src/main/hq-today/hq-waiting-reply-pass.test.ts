import { describe, expect, it, vi } from 'vitest'
import type { PulseWaiting } from '../../shared/pulse-types'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import Database from '../sqlite/sync-database'
import { ensureCommandReceiptsTable } from '../native-chat/agent-session-journal/writing/command-receipt-schema'
import {
  insertCommandReceiptIfAbsent,
  readCommandReceipt
} from '../native-chat/agent-session-journal/writing/command-receipt-table'
import {
  admitWaitingReply,
  readWaitingReplyReceipt
} from '../orca-plus/waiting-replies/waiting-reply-admission'
import {
  hqWaitingRouterSent,
  passHqWaitingReply,
  skipHqWaitingReply
} from './hq-waiting-reply-pass'

function setup(deliverResult = true) {
  let tick = 1_792_184_214_000
  let id = 0
  const db = new PulseDb(':memory:', { now: () => (tick += 1_000), newId: () => `w${++id}` })
  const deliver = vi.fn(async (_waiting: PulseWaiting, _prompt: string) => deliverResult)
  const deps = {
    listOpen: () => db.listWaitings({ status: 'open' }),
    deliver,
    markDelivered: (
      waitingId: string,
      replyTs: string | undefined,
      skipped?: boolean,
      to?: string
    ) => void db.markWaitingReplyDelivered(waitingId, replyTs, skipped, to)
  }
  const answered = (input: { agentSessionId?: string; paneKey?: string }) => {
    const waiting = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      project: 'phone-bot',
      source: 'slack',
      sourceRef: 'slack:D0AAAAAAAAA:1792184200.000100',
      ...input
    })
    db.recordWaitingReply(waiting.id, { text: 'Sun–Thu 9–18', author: 'Anna', ts: '1792184300.1' })
    return waiting
  }
  return { db, deps, deliver, answered }
}

describe('passHqWaitingReply', () => {
  it.each(['handoff', 'lost target'])('recovers a receipt after %s', async (change) => {
    const { db, deps, answered } = setup()
    const journal = new Database(':memory:')
    try {
      journal.exec(
        "CREATE TABLE agent_session_records(session_id TEXT PRIMARY KEY); INSERT INTO agent_session_records VALUES ('first'), ('next')"
      )
      ensureCommandReceiptsTable(journal)
      const waiting = answered({ agentSessionId: 'first' })
      let live = 'first'
      const scope = { kind: 'global' } as const
      const pass = {
        ...deps,
        receipt: (row: PulseWaiting) =>
          readWaitingReplyReceipt(row, async (id) => readCommandReceipt(journal, scope, id)),
        answerTarget: () => ({ sessionId: live, room: 'acme', memory: '' }),
        deliver: (row: PulseWaiting, _prompt: string, valid: () => boolean) =>
          admitWaitingReply(
            row,
            valid,
            async (id) => readCommandReceipt(journal, scope, id),
            async (id, validate) => {
              journal.exec('BEGIN IMMEDIATE')
              validate()
              const { inserted } = insertCommandReceiptIfAbsent(journal, scope, {
                operationId: id,
                callerKey: `trusted-local:hq-waiting-replies:${live}`,
                status: 'accepted',
                sessionId: live,
                method: 'agentSession.send',
                fingerprint: live,
                acceptedAt: 1000,
                result: { kind: 'queued-draft', messageId: id }
              })
              journal.exec('COMMIT')
              expect(inserted).toBe(true)
              return true
            }
          )
      }
      await expect(
        passHqWaitingReply(
          {
            ...pass,
            markDelivered: () => {
              throw new Error('interrupted after admission')
            }
          },
          waiting.id
        )
      ).rejects.toThrow('interrupted')
      live = 'next'
      const retry = change === 'handoff' ? pass : { ...pass, answerTarget: () => null }
      expect(await passHqWaitingReply({ ...retry, expectedSessionId: 'next' }, waiting.id)).toEqual(
        {
          ok: false,
          reason: 'gone',
          alreadyRoutedElsewhere: true
        }
      )
      expect(db.getWaiting(waiting.id)?.replyDeliveredAt).toBeNull()
      expect(await passHqWaitingReply(retry, waiting.id)).toEqual({
        ok: true,
        deliveredTo: 'first'
      })
      expect(db.getWaiting(waiting.id)?.replyDeliveredAt).toBeTypeOf('number')
      expect(db.getWaiting(waiting.id)?.replyDeliveredTo).toBe('first')
      expect(db.getWaiting(waiting.id)?.agentSessionId).toBe('first')
      db.recordWaitingReply(waiting.id, { author: 'Ann', text: 'Updated', ts: '1792184310.1' })
      expect(await passHqWaitingReply(pass, waiting.id)).toEqual({
        ok: true,
        deliveredTo: 'next'
      })
      expect(
        journal
          .prepare('SELECT session_id FROM agent_session_command_receipts ORDER BY rowid')
          .all()
      ).toEqual([{ session_id: 'first' }, { session_id: 'next' }])
    } finally {
      journal.close()
      db.close()
    }
  })

  it('keeps the current answer pending on journal failure or replacement during lookup', async () => {
    const { db, deps, answered } = setup()
    try {
      const waiting = answered({ agentSessionId: 'first' })
      const busy = (row: PulseWaiting) =>
        readWaitingReplyReceipt(row, async () => {
          throw new Error('Journal full')
        })
      expect(await passHqWaitingReply({ ...deps, receipt: busy }, waiting.id)).toEqual({
        ok: false,
        reason: 'no-chat'
      })
      expect(db.getWaiting(waiting.id)?.replyDeliveredAt).toBeNull()
      const receipt = async () => {
        db.recordWaitingReply(waiting.id, { author: 'Ann', text: 'Updated', ts: '1792184310.1' })
        return { sessionId: 'first' }
      }
      expect(await passHqWaitingReply({ ...deps, receipt }, waiting.id)).toEqual({
        ok: false,
        reason: 'gone'
      })
      expect(db.getWaiting(waiting.id)).toMatchObject({
        reply: 'Updated',
        replyDeliveredAt: null,
        replyDeliveredTo: null
      })
    } finally {
      db.close()
    }
  })

  it('holds the answer when the receipt is unreadable or the room changes at admission', async () => {
    const { db, deps, answered } = setup()
    try {
      const waiting = answered({ agentSessionId: 'first' })
      for (const unreadable of [true, false]) {
        let room = 'acme'
        const result = await passHqWaitingReply(
          {
            ...deps,
            answerTarget: () => ({ sessionId: 'first', room, memory: '' }),
            deliver: (row, _prompt, valid) =>
              admitWaitingReply(
                row,
                valid,
                async (operationId) =>
                  unreadable
                    ? { verdict: 'unreadable', operationId, scope: { kind: 'global' } }
                    : { verdict: 'absent' },
                async (_id, validate) => {
                  room = 'private'
                  validate()
                  throw new Error('unexpected send')
                }
              )
          },
          waiting.id
        )
        expect(result).toEqual({ ok: false, reason: 'no-chat' })
        expect(db.getWaiting(waiting.id)?.replyDeliveredAt).toBeNull()
      }
    } finally {
      db.close()
    }
  })

  // Owner 09.12: his 👾 sent the message to a chat by itself (11:51:53); a minute later the same message
  // was read as a person's answer and passed again to the chat that asked, which started a second chat.
  it('an answer the router already sent to a chat is not passed again — marked as reached that chat', async () => {
    const { db, deps, deliver, answered } = setup()
    const waiting = answered({ agentSessionId: 'chat-asker' })
    db.router.recordSend('slack:D0AAAAAAAAA:1792184300.1', 'chat-routed', 1_792_184_310_000)
    const routerSent = hqWaitingRouterSent((channel, ts) => db.router.sentMessage(channel, ts))
    expect(await passHqWaitingReply({ ...deps, routerSent }, waiting.id)).toEqual({
      ok: true
    })
    expect(deliver).not.toHaveBeenCalled()
    const after = db.listWaitings({ direction: 'on-them' }).find((w) => w.id === waiting.id)
    expect(after?.replyDeliveredAt).not.toBeNull()
    expect(after?.replyDeliveredTo).toBe('chat-routed')
  })

  it('an answer of several messages the router sent only one of goes whole to the chat that asked', async () => {
    const { db, deps, deliver } = setup()
    const waiting = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      source: 'slack',
      sourceRef: 'slack:D0AAAAAAAAA:1792184200.000100',
      agentSessionId: 'chat-asker'
    })
    db.recordWaitingReply(waiting.id, {
      text: 'Sun–Thu 9–18. Fri till 13.',
      author: 'Anna',
      ts: '1792184300.2',
      parts: ['1792184300.1', '1792184300.2']
    })
    db.router.recordSend('slack:D0AAAAAAAAA:1792184300.2', 'chat-routed', 1_792_184_310_000)
    const routerSent = hqWaitingRouterSent((channel, ts) => db.router.sentMessage(channel, ts))
    expect(await passHqWaitingReply({ ...deps, routerSent }, waiting.id)).toEqual({ ok: true })
    expect(deliver.mock.calls.map((call) => call[0].agentSessionId)).toEqual(['chat-asker'])

    // Both parts sent by the router, but to two chats.
    const again = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours 2',
      source: 'slack',
      sourceRef: 'slack:D0AAAAAAAAA:1792184200.000100',
      agentSessionId: 'chat-asker'
    })
    db.recordWaitingReply(again.id, {
      text: 'Sat closed. Sun from 9.',
      author: 'Anna',
      ts: '1792184400.2',
      parts: ['1792184400.1', '1792184400.2']
    })
    db.router.recordSend('slack:D0AAAAAAAAA:1792184400.1', 'chat-other', 1_792_184_410_000)
    db.router.recordSend('slack:D0AAAAAAAAA:1792184400.2', 'chat-routed', 1_792_184_420_000)
    // Parts in two chats: no one chat has it whole — it goes to the asker.
    expect(await passHqWaitingReply({ ...deps, routerSent }, again.id)).toEqual({ ok: true })
    expect(deliver).toHaveBeenCalledTimes(2)
    expect(
      db.listWaitings({ direction: 'on-them' }).find((w) => w.id === again.id)?.replyParts
    ).toEqual(['1792184400.1', '1792184400.2'])
  })

  it('an answer of several messages the router sent whole to one chat is not passed again', async () => {
    const { db, deps, deliver } = setup()
    const waiting = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      source: 'slack',
      sourceRef: 'slack:D0AAAAAAAAA:1792184200.000100',
      agentSessionId: 'chat-asker'
    })
    db.recordWaitingReply(waiting.id, {
      text: 'Sat closed. Sun from 9.',
      author: 'Anna',
      ts: '1792184400.2',
      parts: ['1792184400.1', '1792184400.2']
    })
    db.router.recordSend('slack:D0AAAAAAAAA:1792184400.1', 'chat-routed', 1_792_184_410_000)
    db.router.recordSend('slack:D0AAAAAAAAA:1792184400.2', 'chat-routed', 1_792_184_420_000)
    const routerSent = hqWaitingRouterSent((channel, ts) => db.router.sentMessage(channel, ts))
    expect(await passHqWaitingReply({ ...deps, routerSent }, waiting.id)).toEqual({ ok: true })
    expect(deliver).not.toHaveBeenCalled()
  })

  it('an answer the router sent nowhere (or to another channel) still goes to the chat that asked', async () => {
    const { db, deps, deliver, answered } = setup()
    const waiting = answered({ agentSessionId: 'chat-asker' })
    db.router.recordSend('slack:C0BBBBBBBBB:1792184300.1', 'chat-routed', 1_792_184_310_000)
    const routerSent = hqWaitingRouterSent((channel, ts) => db.router.sentMessage(channel, ts))
    expect(await passHqWaitingReply({ ...deps, routerSent }, waiting.id)).toEqual({ ok: true })
    expect(deliver.mock.calls.map((call) => call[0].agentSessionId)).toEqual(['chat-asker'])
  })

  it('sends the answer to the chat that took over after a handoff, the asker only as a fallback', async () => {
    const { deps, deliver, answered } = setup()
    const waiting = answered({ agentSessionId: 'chat-old' })
    deliver.mockImplementation(async (w: PulseWaiting) => w.agentSessionId === 'chat-new')
    const result = await passHqWaitingReply({ ...deps, liveChat: () => 'chat-new' }, waiting.id)
    expect(result).toEqual({ ok: true })
    expect(deliver.mock.calls.map((call) => call[0].agentSessionId)).toEqual(['chat-new'])
  })

  // Router v3 T3 (03.12): the asker that handed its work on only passed the answer on again.
  it('never falls back to the asking chat once another took over; the caller tries its Lead', async () => {
    const { deps, deliver, answered } = setup()
    const waiting = answered({ agentSessionId: 'chat-old' })
    deliver.mockImplementation(async (w: PulseWaiting) => w.agentSessionId === 'chat-old')
    expect(
      await passHqWaitingReply({ ...deps, liveChat: () => 'chat-new' }, waiting.id)
    ).toMatchObject({ ok: false, reason: 'chat-closed', liveSessionId: 'chat-new' })
    expect(deliver.mock.calls.map((call) => call[0].agentSessionId)).toEqual(['chat-new'])
  })

  it('hands the answer to the chat once, naming the project, and marks it handled', async () => {
    const { db, deps, deliver, answered } = setup()
    const waiting = answered({ agentSessionId: 'chat-1' })
    expect(await passHqWaitingReply(deps, waiting.id)).toEqual({ ok: true })
    expect(deliver.mock.calls[0]?.[1]).toContain('Sun–Thu 9–18')
    expect(deliver.mock.calls[0]?.[1]).toContain('project phone-bot')
    expect(db.getWaiting(waiting.id)?.replyDeliveredAt).toEqual(expect.any(Number))
    expect(await passHqWaitingReply(deps, waiting.id)).toEqual({ ok: false, reason: 'gone' })
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('passes only the answer the owner saw; a newer one keeps its own card', async () => {
    const { db, deps, deliver, answered } = setup()
    const waiting = answered({ agentSessionId: 'chat-1' })
    db.recordWaitingReply(waiting.id, {
      text: 'Actually Sun–Fri',
      author: 'Anna',
      ts: '1792184400.1'
    })
    expect(await passHqWaitingReply(deps, waiting.id, '1792184300.1')).toEqual({
      ok: false,
      reason: 'gone'
    })
    skipHqWaitingReply(deps, waiting.id, '1792184300.1')
    expect(deliver).not.toHaveBeenCalled()
    expect(db.getWaiting(waiting.id)?.replyDeliveredAt).toBeNull()
  })

  it('sends one turn when Pass is pressed twice at once', async () => {
    const { deps, deliver, answered } = setup()
    const waiting = answered({ agentSessionId: 'chat-1' })
    const [first, second] = await Promise.all([
      passHqWaitingReply(deps, waiting.id, '1792184300.1'),
      passHqWaitingReply(deps, waiting.id, '1792184300.1')
    ])
    expect([first, second]).toEqual([{ ok: true }, { ok: false, reason: 'gone' }])
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('reports a closed chat and keeps the answer for another try', async () => {
    const { db, deps, answered } = setup(false)
    const waiting = answered({ agentSessionId: 'chat-closed' })
    expect(await passHqWaitingReply(deps, waiting.id)).toMatchObject({
      ok: false,
      reason: 'chat-closed',
      liveSessionId: 'chat-closed',
      prompt: expect.any(String)
    })
    expect(db.getWaiting(waiting.id)?.replyDeliveredAt).toBeNull()
  })

  it('never hands an answer to a terminal pane, which may be a bare shell by now', async () => {
    const { deps, deliver, answered } = setup()
    const waiting = answered({ paneKey: 'tab-1:leaf-1' })
    expect(await passHqWaitingReply(deps, waiting.id)).toEqual({ ok: false, reason: 'no-chat' })
    expect(deliver).not.toHaveBeenCalled()
  })

  it('skips an answer without sending it anywhere', () => {
    const { db, deps, deliver, answered } = setup()
    const waiting = answered({ agentSessionId: 'chat-1' })
    skipHqWaitingReply(deps, waiting.id)
    expect(deliver).not.toHaveBeenCalled()
    expect(db.getWaiting(waiting.id)?.replyDeliveredAt).toEqual(expect.any(Number))
  })

  it('claims no chat for an answer sent to a chat the launch did not name (Codex 04.12)', () => {
    const { db, deps, answered } = setup()
    const waiting = answered({ agentSessionId: 'chat-1' })
    skipHqWaitingReply(deps, waiting.id, undefined, { to: null })
    expect(db.getWaiting(waiting.id)?.replySkipped).toBe(true)
  })
})

it('keeps the answer pending when the live delivery address changed after approval', async () => {
  const { db, deps, answered } = setup()
  try {
    const waiting = answered({ agentSessionId: 'original' })
    const result = await passHqWaitingReply(
      { ...deps, liveChat: () => 'successor', expectedSessionId: 'original' },
      waiting.id,
      '1792184300.1'
    )
    expect(result).toEqual({ ok: false, reason: 'gone' })
    expect(db.listWaitings({ status: 'open' })[0].replyDeliveredAt).toBeNull()
  } finally {
    db.close()
  }
})

it('does not acknowledge another chat’s routing receipt as a pass to the approved chat', async () => {
  const { db, deps, answered } = setup()
  try {
    const waiting = answered({ agentSessionId: 'original' })
    const result = await passHqWaitingReply(
      { ...deps, routerSent: () => 'different', expectedSessionId: 'original' },
      waiting.id,
      '1792184300.1'
    )
    expect(result).toEqual({ ok: false, reason: 'gone', alreadyRoutedElsewhere: true })
    expect(db.listWaitings({ status: 'open' })[0].replyDeliveredAt).toBeNull()
  } finally {
    db.close()
  }
})
