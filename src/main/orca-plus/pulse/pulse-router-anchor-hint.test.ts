import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendChatEvent } from './pulse-chat-events'
import { PulseCore } from './pulse-core'
import { routerAnchorChain } from './pulse-router-anchor'
import { anchorHintOf, freshAnchorHint, recordAnchorHint } from './pulse-router-anchor-hint'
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

  it('a DM mark counts as their word only when they wrote the marked message (Codex 08.12)', () => {
    const mark = (c: PulseCore, ts: string, authorId: string): void =>
      appendChatEvent(c, {
        kind: 'mark',
        at: 160_000,
        channel: 'D1',
        ts,
        detail: { mark: 'intake', authorId },
        dedupe: `mark:D1:${ts}`
      })
    // Their answer an hour later: the mark is well before its burst.
    const dm = {
      ...reply,
      channel: 'D1',
      ts: '3600.000001',
      threadTs: null,
      venue: 'dm' as const,
      at: 3_600_000
    }
    const owners = core()
    session(owners, 'chat-a', 'acme/w-ann-task')
    session(owners, 'chat-b', 'acme/w-bob-task')
    send(owners, 'chat-a', 'D1', '100.000001', null)
    send(owners, 'chat-b', 'D1', '150.000001', null)
    // The owner marked one of our own messages between the two sends: no word of theirs.
    mark(owners, '120.000001', 'U0')
    expect(recordAnchorHint(owners, dm, 5_000)).toMatchObject({ ok: false, reason: 'two-chats' })
    const theirs = core()
    session(theirs, 'chat-a', 'acme/w-ann-task')
    session(theirs, 'chat-b', 'acme/w-bob-task')
    send(theirs, 'chat-a', 'D1', '100.000001', null)
    send(theirs, 'chat-b', 'D1', '150.000001', null)
    mark(theirs, '120.000001', 'U1')
    expect(recordAnchorHint(theirs, dm, 5_000)).toMatchObject({ ok: true, target: 'chat-b' })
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

describe('freshAnchorHint', () => {
  it('resolves again past the kept hint and logs nothing (the send-time recheck)', () => {
    const c = core()
    session(c, 'chat-a', 'acme/w-ann-task')
    session(c, 'chat-b', 'acme/w-bob-task')
    send(c, 'chat-a', 'C1', '100.000001', null)
    const kept = recordAnchorHint(c, reply, 5_000)
    expect(kept).toMatchObject({ ok: true, target: 'chat-a' })
    // Another chat's send lands in the thread while the card is guessed, older than the 👾's message.
    send(c, 'chat-b', 'C1', '150.000001', '100.000001')
    expect(recordAnchorHint(c, reply, 9_000)).toEqual(kept)
    const fresh = freshAnchorHint(c, reply, 9_000)
    expect(fresh).not.toMatchObject({ ok: true, target: 'chat-a' })
    expect(hints(c)).toHaveLength(1)
  })
})

describe('routerAnchorChain: who asked comes before the work it wrote for', () => {
  const link = (c: PulseCore, chat: string, parent: string): void => {
    c.db
      .prepare(
        "INSERT INTO chat_links (session_id, parent_session_id, via, at) VALUES (?, ?, 'launch', 10)"
      )
      .run(chat, parent)
  }
  const close = (c: PulseCore, chat: string): void => {
    c.db
      .prepare("UPDATE sessions SET state = 'closed', closed_at = 20 WHERE session_id = ?")
      .run(chat)
  }
  function asked(): PulseCore {
    const c = core()
    session(c, 'root', 'acme/w-root')
    session(c, 'asker', 'acme/w-asker')
    session(c, 'asker-2', 'acme/w-asker-2')
    link(c, 'asker', 'root')
    c.db
      .prepare("UPDATE sessions SET parent_session_id = 'asker' WHERE session_id = 'asker-2'")
      .run()
    return c
  }

  it('the asker closed, its successor open → the successor, not the work root', () => {
    const c = asked()
    close(c, 'asker')
    expect(routerAnchorChain(c, 'asker')).toMatchObject({
      target: 'asker-2',
      revive: false,
      otherWork: true,
      chain: [
        { kind: 'anchor', chat: 'asker' },
        { kind: 'handoff', chat: 'asker-2' }
      ]
    })
  })

  it('the work the owner confirmed on Approve does not outrank the open asker', () => {
    const c = core()
    session(c, 'asker', 'acme/w-asker')
    session(c, 'root', 'acme/w-root')
    expect(routerAnchorChain(c, 'asker', 'root')).toMatchObject({
      target: 'asker',
      otherWork: true
    })
  })

  it('the asker and its successor closed → the work root', () => {
    const c = asked()
    close(c, 'asker')
    close(c, 'asker-2')
    expect(routerAnchorChain(c, 'asker')).toMatchObject({
      target: 'root',
      revive: false,
      otherWork: true,
      chain: [
        { kind: 'anchor', chat: 'asker' },
        { kind: 'work', chat: 'root' }
      ]
    })
  })

  it('a chat writing for its own work carries no other-work sign', () => {
    const c = core()
    session(c, 'root', 'acme/w-root')
    expect(routerAnchorChain(c, 'root').otherWork).toBe(false)
  })

  it('two one-off chats of one work in a DM stay one work, not «two-chats»', () => {
    const c = core()
    session(c, 'root', 'acme/w-root')
    session(c, 'one-a', 'acme/w-one-a')
    session(c, 'one-b', 'acme/w-one-b')
    link(c, 'one-a', 'root')
    link(c, 'one-b', 'root')
    send(c, 'one-a', 'D1', '100.000001', null)
    send(c, 'one-b', 'D1', '150.000001', null)
    const dm = { ...reply, channel: 'D1', threadTs: null, venue: 'dm' as const }
    expect(recordAnchorHint(c, dm, 5_000)).toMatchObject({
      ok: true,
      target: 'one-b',
      otherWork: true
    })
  })
})
