import { afterEach, describe, expect, it } from 'vitest'
import { PulseCore } from './pulse-core'
import { recordJournal } from './pulse-journal'
import {
  aiIsOwnSend,
  aiMarkOf,
  aiMarksToFinish,
  finishAiMark,
  recordAiTaken,
  releaseAiTaken
} from './pulse-ai-marks'

const open: PulseCore[] = []
function core(): PulseCore {
  const c = new PulseCore(':memory:', { now: () => 10_000 })
  open.push(c)
  return c
}
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})
function session(c: PulseCore, id: string, closedAt: number | null = null): void {
  c.db
    .prepare(
      `INSERT INTO sessions (session_id, workspace, state, opened_at, last_activity_at, closed_at)
       VALUES (?, 'w', 'working', 1, 1, ?)`
    )
    .run(id, closedAt)
}
function close(c: PulseCore, id: string, at: number): void {
  c.db.prepare('UPDATE sessions SET closed_at = ? WHERE session_id = ?').run(at, id)
}
function handoff(c: PulseCore, from: string, to: string, at: number): void {
  c.db
    .prepare(
      `INSERT INTO journal (id, at, workspace, kind, session_id, title, needs, ref_kind, ref_id, source)
       VALUES (?, ?, 'w', 'session.handoff', ?, 'Handoff', 'nobody', 'session', ?, 'test')`
    )
    .run(`h-${from}-${to}`, at, to, from)
}
function report(c: PulseCore, chat: string, at: number, title: string, needs = 'nobody'): void {
  recordJournal(c, [
    {
      workspace: 'w',
      kind: 'chat.report',
      at,
      project: 'acme',
      address: null,
      sessionId: chat,
      personId: null,
      title,
      needs,
      status: needs === 'nobody' ? 'done' : 'open',
      replyTo: null,
      refKind: 'session',
      refId: chat,
      source: 'chat-report',
      dedupeKey: `r:${chat}:${at}`
    }
  ])
}
const take = (c: PulseCore, chat: string, at: number, ts = '111.1') =>
  recordAiTaken(c, { channel: 'D1', ts, chat, via: 'owner', at })

describe('slack_ai_marks: which chat has which Slack message', () => {
  it('a take is news once per chat; a released one is news again', () => {
    const c = core()
    session(c, 's1')
    expect(take(c, 's1', 100)).toBe(true)
    expect(take(c, 's1', 200)).toBe(false)
    expect(aiMarkOf(c, 'D1', '111.1')).toMatchObject({ chat: 's1', liveChat: 's1', at: 100 })
    releaseAiTaken(c, { channel: 'D1', ts: '111.1', at: 300 })
    expect(aiMarkOf(c, 'D1', '111.1')).toBeNull()
    expect(take(c, 's1', 400)).toBe(true)
    expect(aiMarkOf(c, 'D1', '111.1')).toMatchObject({ at: 400, doneAt: null })
  })

  it('finishes when the chat closed DONE after it took the message, once', () => {
    const c = core()
    session(c, 's1')
    take(c, 's1', 100)
    expect(aiMarksToFinish(c, 0)).toEqual([])
    report(c, 's1', 150, 'DONE: invoice sent')
    close(c, 's1', 200)
    expect(aiMarksToFinish(c, 0)).toMatchObject([{ channel: 'D1', ts: '111.1', chat: 's1' }])
    finishAiMark(c, { channel: 'D1', ts: '111.1', chat: 's1', at: 250 })
    expect(aiMarksToFinish(c, 0)).toEqual([])
    expect(aiMarkOf(c, 'D1', '111.1')).toMatchObject({ doneAt: 250 })
  })

  it('no ✅ on BLOCKED / NEEDS DECISION, a close before the take, or one before `since`', () => {
    const c = core()
    session(c, 'blocked')
    session(c, 'asks')
    session(c, 'early', 50)
    take(c, 'blocked', 100, '1.1')
    take(c, 'asks', 100, '2.2')
    take(c, 'early', 100, '3.3')
    report(c, 'blocked', 150, 'acme/billing: BLOCKED — no token')
    report(c, 'asks', 150, 'NEEDS DECISION: which plan?', 'owner:reply')
    close(c, 'blocked', 200)
    close(c, 'asks', 200)
    expect(aiMarksToFinish(c, 0)).toEqual([])
    session(c, 'old')
    take(c, 'old', 100, '4.4')
    close(c, 'old', 200)
    expect(aiMarksToFinish(c, 500)).toEqual([])
    expect(aiMarksToFinish(c, 0).map((mark) => mark.chat)).toEqual(['old'])
  })

  it('follows a handoff: the ✅ waits for the chat that carries the work now', () => {
    const c = core()
    session(c, 'a')
    session(c, 'b')
    take(c, 'a', 100)
    handoff(c, 'a', 'b', 150)
    close(c, 'a', 160)
    expect(aiMarksToFinish(c, 0)).toEqual([])
    expect(aiMarkOf(c, 'D1', '111.1')).toMatchObject({ chat: 'a', liveChat: 'b' })
    close(c, 'b', 300)
    expect(aiMarksToFinish(c, 0)).toMatchObject([{ chat: 'a', liveChat: 'b' }])
  })

  it('a released message is never thanked', () => {
    const c = core()
    session(c, 's1')
    take(c, 's1', 100)
    releaseAiTaken(c, { channel: 'D1', ts: '111.1', at: 120 })
    close(c, 's1', 200)
    expect(aiMarksToFinish(c, 0)).toEqual([])
  })

  it("`keep` ends every other chat's row — the owner moved the message to that one", () => {
    const c = core()
    session(c, 'a')
    session(c, 'b')
    take(c, 'a', 100)
    take(c, 'b', 200)
    releaseAiTaken(c, { channel: 'D1', ts: '111.1', keep: 'b', at: 210 })
    close(c, 'a', 300)
    expect(aiMarksToFinish(c, 0)).toEqual([])
    expect(aiMarkOf(c, 'D1', '111.1')).toMatchObject({ chat: 'b' })
  })

  it('knows a message our chat sent itself', () => {
    const c = core()
    expect(aiIsOwnSend(c, 'C1', '5.5')).toBe(false)
    c.db
      .prepare(
        `INSERT INTO chat_events (at, kind, session_id, channel, ts, source, dedupe)
         VALUES (1, 'send', 's1', 'C1', '5.5', 'test', 'd1')`
      )
      .run()
    expect(aiIsOwnSend(c, 'C1', '5.5')).toBe(true)
  })
})
