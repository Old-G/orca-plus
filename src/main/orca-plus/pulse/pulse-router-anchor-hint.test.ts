import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendChatEvent } from './pulse-chat-events'
import { PulseCore } from './pulse-core'
import { anchorHintOf, recordAnchorHint } from './pulse-router-anchor-hint'
import { routerExplain } from './pulse-router-explain'

const open: PulseCore[] = []
function core(): PulseCore {
  const c = new PulseCore(':memory:', { now: () => 1_000, newId: () => 'x' })
  open.push(c)
  return c
}
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
  vi.restoreAllMocks()
})
function session(c: PulseCore, id: string, address: string): void {
  c.db
    .prepare(
      `INSERT INTO sessions (session_id, address, workspace, state, opened_at, last_activity_at)
       VALUES (?, ?, 'w', 'working', 10, 10)`
    )
    .run(id, address)
}
function send(
  c: PulseCore,
  chat: string,
  channel: string,
  ts: string,
  thread: string | null
): void {
  appendChatEvent(c, {
    kind: 'send',
    at: Math.round(Number(ts) * 1000),
    sessionId: chat,
    channel,
    ts,
    threadTs: thread,
    dedupe: `send:${channel}:${ts}`
  })
}
const reply = {
  channel: 'C1',
  ts: '200.000001',
  threadTs: '100.000001',
  venue: 'channel' as const,
  authorId: 'U1',
  at: 200_000
}
const hints = (c: PulseCore): Record<string, unknown>[] =>
  c.db.prepare("SELECT * FROM chat_events WHERE kind = 'anchor_hint'").all()

describe('recordAnchorHint', () => {
  it('logs the anchor chat and its chain once per message, and reads it back', () => {
    const c = core()
    session(c, 'chat-a', 'acme/w-ann-task')
    send(c, 'chat-a', 'C1', '100.000001', null)
    const hint = recordAnchorHint(c, reply, 5_000)
    expect(hint).toMatchObject({ ok: true, target: 'chat-a', revive: false, at: 5_000 })
    expect(hint?.ok && hint.why).toContain('Our message in this thread came from')
    const rows = hints(c)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      session_id: 'chat-a',
      channel: 'C1',
      ts: '200.000001',
      thread_ts: '100.000001',
      ref: 'slack:C1:200.000001'
    })
    expect(anchorHintOf(c, 'C1', '200.000001')).toEqual(hint)
    // A second 👾 pass on the same message keeps the first hint (the one as of the mark).
    send(c, 'chat-a', 'C1', '150.000001', '100.000001')
    expect(recordAnchorHint(c, reply, 9_000)).toEqual(hint)
    expect(hints(c)).toHaveLength(1)
  })

  it('logs «no answer» with its reason when nothing of ours is there', () => {
    const c = core()
    const hint = recordAnchorHint(c, reply, 5_000)
    expect(hint).toMatchObject({ ok: false, reason: 'no-anchor', anchor: null })
    expect(hints(c)[0]).toMatchObject({ session_id: null, channel: 'C1' })
  })

  it('two works writing to them in a DM → «two-chats» naming both chats', () => {
    const c = core()
    session(c, 'chat-a', 'acme/w-ann-task')
    session(c, 'chat-b', 'acme/w-bob-task')
    send(c, 'chat-a', 'D1', '100.000001', null)
    send(c, 'chat-b', 'D1', '150.000001', null)
    const dm = { ...reply, channel: 'D1', threadTs: null, venue: 'dm' as const }
    const hint = recordAnchorHint(c, dm, 5_000)
    expect(hint).toMatchObject({ ok: false, reason: 'two-chats' })
    expect(hint && !hint.ok && [...hint.candidates].sort()).toEqual(['chat-a', 'chat-b'])
  })

  it('never throws: no log table → null and a warning', () => {
    const c = core()
    c.db.exec('DROP TABLE chat_events')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(recordAnchorHint(c, reply, 5_000)).toBeNull()
    expect(anchorHintOf(c, 'C1', '200.000001')).toBeNull()
    expect(warn).toHaveBeenCalled()
  })

  it('shows in `orca hq route explain` beside the router signals', () => {
    const c = core()
    session(c, 'chat-a', 'acme/w-ann-task')
    send(c, 'chat-a', 'C1', '100.000001', null)
    recordAnchorHint(c, reply, 5_000)
    const result = routerExplain(c, 'slack:C1:200.000001')
    expect(result.anchor).toMatchObject({ ok: true, target: 'chat-a' })
    expect(result.names['chat-a']).toBeTruthy()
    const none = core()
    recordAnchorHint(none, reply, 5_000)
    const seen = routerExplain(none, 'slack:C1:200.000001')
    expect(seen.found).toBe(true)
    expect(seen.anchor).toMatchObject({ ok: false, reason: 'no-anchor' })
  })
})
