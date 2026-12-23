// Custom build (router v4 T2, owner 08.12 «делай»): one append-only log of what happened to a chat, by its
// session id — a message it sent (with the Slack ts the send returned), a chat it launched or handed work
// to, a handoff («chat 2»), a Lead move, its close, a 👾, the router's route and send, the owner's choice.
// The router tables keep their current state (a Lead move is upserted, a route replaced); this log keeps
// every step in order, so a resolver or a replay reads one table. Rows are never updated (a trigger
// refuses it); old ones go after `hqChatEventsKeepDays` (default 60).
//
// Why a side table (no user_version bump, like chat_roles): the build before this one still opens the
// file, and undoing it is `DROP TABLE chat_events` (and its step marks, `chat_events_steps`) — no other
// table changes.
import type { PulseCore } from './pulse-core'
import { CHAT_EVENTS_BACKFILL, CHAT_EVENTS_PLAN_HANDOVERS } from './pulse-chat-events-backfill'

export { CHAT_EVENTS_BACKFILL }

export const CHAT_EVENT_KINDS = [
  'send',
  'launch',
  'relay',
  'handoff',
  'lead_move',
  'lead_handover',
  'close',
  'mark',
  'answer_mark',
  'route',
  'router_send',
  'router_refusal',
  'outcome',
  'owner_choice',
  'bind_choice',
  // Router v4 T3b: the anchor resolver's candidate and chain for a 👾 — a hint, the route is unchanged.
  'anchor_hint',
  // Router v4 T5: the owner sent a 👾 to another chat than the offered one — the chats and the gold line.
  'route_fix',
  // The owner opened HQ's line about a chat that closed or stopped (hq-stopped-line).
  'line_seen',
  // T23: the window started the chat with a prompt; `byOwner` false — the router or a night run did.
  'opened'
] as const
export type ChatEventKind = (typeof CHAT_EVENT_KINDS)[number]

export const CHAT_EVENTS_KEEP_DAYS_DEFAULT = 60
const DAY_MS = 24 * 60 * 60_000

export const CHAT_EVENTS_TABLE = `
CREATE TABLE IF NOT EXISTS chat_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  session_id TEXT,
  other_session_id TEXT,
  channel TEXT,
  ts TEXT,
  thread_ts TEXT,
  ref TEXT,
  source TEXT NOT NULL,
  detail TEXT,
  dedupe TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_events_dedupe ON chat_events(dedupe);
CREATE INDEX IF NOT EXISTS chat_events_by_session ON chat_events(session_id, at);
CREATE INDEX IF NOT EXISTS chat_events_by_other ON chat_events(other_session_id, at);
CREATE INDEX IF NOT EXISTS chat_events_by_place ON chat_events(channel, thread_ts, at);
CREATE INDEX IF NOT EXISTS chat_events_by_ts ON chat_events(channel, ts);
CREATE INDEX IF NOT EXISTS chat_events_by_kind ON chat_events(kind, at);
CREATE INDEX IF NOT EXISTS chat_events_by_at ON chat_events(at);
CREATE TRIGGER IF NOT EXISTS chat_events_append_only BEFORE UPDATE ON chat_events
BEGIN SELECT RAISE(ABORT, 'chat_events is append-only'); END;
CREATE TABLE IF NOT EXISTS chat_events_steps (step TEXT PRIMARY KEY, at INTEGER NOT NULL);
`

/** Creates the log; on the first open that makes it, fills it from the older tables. One savepoint: an
 *  open that stops half-way leaves no table, so the next one fills it again. A failure only warns — the
 *  log is a side record, and the database must still open. */
export function ensureChatEvents(db: {
  prepare: (sql: string) => { get: () => unknown }
  exec: (sql: string) => unknown
}): void {
  db.exec('SAVEPOINT chat_events_init')
  try {
    const had = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chat_events'")
      .get()
    db.exec(CHAT_EVENTS_TABLE)
    if (!had) {
      db.exec(CHAT_EVENTS_BACKFILL)
    } else if (!db.prepare("SELECT 1 FROM chat_events_steps WHERE step = 'plan_handovers'").get()) {
      // Codex 08.12: a log made before plan handovers were kept gets them once; the step mark (r2), not
      // the rows, says it ran — retention may drop the rows.
      db.exec(CHAT_EVENTS_PLAN_HANDOVERS)
    }
    db.exec('RELEASE chat_events_init')
  } catch (error) {
    db.exec('ROLLBACK TO chat_events_init')
    db.exec('RELEASE chat_events_init')
    console.warn('[chat-events] create or backfill failed', error)
  }
}

export type ChatEventInput = {
  kind: ChatEventKind
  at: number
  /** The chat the event is about: the sender, the launched chat, the new chat of a handoff, the chosen one. */
  sessionId?: string | null
  /** The other chat: the parent, the chat handed off from, the new Lead, the offered chat. */
  otherSessionId?: string | null
  channel?: string | null
  ts?: string | null
  threadTs?: string | null
  /** A card key, a ledger conversation key, a draft. */
  ref?: string | null
  detail?: Record<string, unknown> | null
  /** One fact once: the same key from a re-run, a poll or the backfill adds nothing. */
  dedupe: string
}

let keepDays: () => number | null | undefined = () => null
let prunedAt = 0
const PRUNE_EVERY_MS = 6 * 60 * 60_000

/** The kept days, from the settings (`hqChatEventsKeepDays`); read when a write prunes. */
export function provideChatEventsKeepDays(read: () => number | null | undefined): void {
  keepDays = read
}

/** Appends one event; never throws — the log is a side record and must not undo the write it follows. A
 *  Slack card key in `ref` names the message, so a lookup by place finds routes and outcomes too. Old rows
 *  go at most every six hours, on a write — no timer of its own. */
export function appendChatEvent(core: PulseCore, event: ChatEventInput): void {
  const place = !event.channel && event.ref ? slackPlaceOfKey(event.ref) : null
  try {
    // Codex r2: a reply's card key names the reply, not its thread; the root comes from an earlier event of
    // the same message that knew it (the 👾 seen in intake, a route), so a lookup by thread finds it.
    const threadTs =
      event.threadTs || (place?.ts ? threadRootOf(core, place.channel, place.ts) : null)
    core.db
      .prepare(
        'INSERT OR IGNORE INTO chat_events (at, kind, session_id, other_session_id, channel, ts, thread_ts, ' +
          "ref, source, detail, dedupe) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'live', ?, ?)"
      )
      .run(
        event.at,
        event.kind,
        event.sessionId || null,
        event.otherSessionId || null,
        event.channel || place?.channel || null,
        event.ts || place?.ts || null,
        threadTs,
        event.ref || null,
        event.detail ? JSON.stringify(event.detail) : null,
        event.dedupe
      )
    const now = core.clock.now()
    if (now - prunedAt >= PRUNE_EVERY_MS) {
      prunedAt = now
      pruneChatEvents(core, now, keepDays())
    }
  } catch (error) {
    console.warn('[chat-events] append failed', event.kind, event.dedupe, error)
  }
}

function threadRootOf(core: PulseCore, channel: string, ts: string): string | null {
  const row = core.db
    .prepare(
      'SELECT thread_ts FROM chat_events WHERE channel = ? AND ts = ? AND thread_ts IS NOT NULL LIMIT 1'
    )
    .get(channel, ts)
  return typeof row?.thread_ts === 'string' ? row.thread_ts : null
}

/** Slack's place in a card or ledger key: `slack:<channel>:<ts>` (also `hq-intake:`). */
export function slackPlaceOfKey(key: string): { channel: string; ts: string | null } | null {
  const match = /^(?:slack|hq-intake):([A-Z0-9]+):(\d+\.\d+)?$/.exec(key)
  return match ? { channel: match[1], ts: match[2] ?? null } : null
}

/** A 👾 or 🆕 seen on a Slack message: one per message, whichever writer noticed it first; `threadTs` is
 *  the thread root when the message is a reply. */
export function appendMarkEvent(
  core: PulseCore,
  key: string,
  at: number,
  detail?: Record<string, unknown>,
  threadTs?: string | null
): void {
  const place = slackPlaceOfKey(key)
  // Codex r3: the intake poll sees the same reaction every half minute — a known one writes nothing.
  let seen: unknown
  try {
    seen = place?.ts
      ? core.db
          .prepare('SELECT 1 FROM chat_events WHERE dedupe = ?')
          .get(`mark:${place.channel}:${place.ts}`)
      : undefined
  } catch {
    // Codex r4: no log table (its create failed) must not stop the poll that called this.
    return
  }
  if (!place?.ts || seen) {
    return
  }
  appendChatEvent(core, {
    kind: 'mark',
    at,
    channel: place.channel,
    ts: place.ts,
    threadTs: threadTs ?? null,
    ref: key,
    detail: detail ?? null,
    dedupe: `mark:${place.channel}:${place.ts}`
  })
}

/** A message a chat sent; `ts` is the one the send itself returned. */
export function appendSendEvent(
  core: PulseCore,
  send: {
    key: string
    ts: string
    at: number
    sessionId: string | null
    decisionId: string | null
    detail?: Record<string, unknown>
  }
): void {
  const place = /^slack:([A-Z0-9]+):(\d+\.\d+)?$/.exec(send.key)
  const draft = send.decisionId
    ? core.db.prepare('SELECT draft_id FROM decisions WHERE id = ?').get(send.decisionId)
    : undefined
  appendChatEvent(core, {
    kind: 'send',
    at: send.at,
    sessionId: send.sessionId,
    channel: place?.[1] ?? null,
    ts: place ? send.ts : null,
    threadTs: place?.[2] ?? null,
    ref: send.key,
    detail: {
      decisionId: send.decisionId,
      draftId: draft?.draft_id ?? null,
      ...send.detail
    },
    dedupe: `send:${place ? place[1] : send.key}:${send.ts}`
  })
}

export type ChatEventRow = {
  id: number
  at: number
  kind: string
  sessionId: string | null
  otherSessionId: string | null
  channel: string | null
  ts: string | null
  threadTs: string | null
  ref: string | null
  source: string
  detail: Record<string, unknown> | null
}

function toRow(row: Record<string, unknown>): ChatEventRow {
  const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)
  let detail: Record<string, unknown> | null = null
  try {
    detail = typeof row.detail === 'string' ? JSON.parse(row.detail) : null
  } catch {
    detail = null
  }
  return {
    id: Number(row.id),
    at: Number(row.at),
    kind: String(row.kind),
    sessionId: text(row.session_id),
    otherSessionId: text(row.other_session_id),
    channel: text(row.channel),
    ts: text(row.ts),
    threadTs: text(row.thread_ts),
    ref: text(row.ref),
    source: String(row.source),
    detail
  }
}

/** A chat's events, either side, oldest first. */
export function chatEventsOf(core: PulseCore, sessionId: string, limit = 500): ChatEventRow[] {
  return core.db
    .prepare(
      'SELECT * FROM chat_events WHERE session_id = ? OR other_session_id = ? ORDER BY at, id LIMIT ?'
    )
    .all(sessionId, sessionId, limit)
    .map(toRow)
}

/** T21: each chat's latest close at or after `since`. */
export function chatClosesSince(core: PulseCore, since: number): Map<string, number> {
  try {
    return new Map(
      core.db
        .prepare(
          "SELECT session_id, MAX(at) AS at FROM chat_events WHERE kind = 'close' AND at >= ? " +
            'AND session_id IS NOT NULL GROUP BY session_id'
        )
        .all(since)
        .map((row) => [String(row.session_id), Number(row.at)])
    )
  } catch (error) {
    // The log is a side record: without it the chats list still answers.
    console.warn('[chat-events] closes not read', error)
    return new Map()
  }
}

/** The events at one Slack thread (by its root) or message, oldest first. */
export function chatEventsAtPlace(
  core: PulseCore,
  channel: string,
  threadTs: string,
  limit = 500
): ChatEventRow[] {
  return core.db
    .prepare(
      'SELECT * FROM chat_events WHERE channel = ? AND (thread_ts = ? OR ts = ?) ORDER BY at, id LIMIT ?'
    )
    .all(channel, threadTs, threadTs, limit)
    .map(toRow)
}

/** Drops events older than `days` (unset or not a positive number = the default 60); the count gone. */
export function pruneChatEvents(core: PulseCore, now: number, days?: number | null): number {
  const keep =
    typeof days === 'number' && Number.isFinite(days) && days > 0
      ? days
      : CHAT_EVENTS_KEEP_DAYS_DEFAULT
  const result = core.db.prepare('DELETE FROM chat_events WHERE at < ?').run(now - keep * DAY_MS)
  return Number(result.changes)
}

/** Custom build (T23): of `ids`, who a window said started each; a chat no window started with a prompt is absent. */
export function chatsOpenedBy(core: PulseCore, ids: readonly string[]): Map<string, boolean> {
  const read = core.db.prepare(
    "SELECT detail FROM chat_events WHERE session_id = ? AND kind = 'opened'"
  )
  const found = new Map<string, boolean>()
  for (const id of ids) {
    const row = read.get(id)
    if (typeof row?.detail === 'string') {
      found.set(id, JSON.parse(row.detail).byOwner === true)
    }
  }
  return found
}

export function pulseChatEvents(core: () => PulseCore) {
  return {
    append: (event: ChatEventInput): void => appendChatEvent(core(), event),
    of: (sessionId: string, limit?: number) => chatEventsOf(core(), sessionId, limit),
    opened: (sessionId: string, byOwner: boolean, at: number): void =>
      appendChatEvent(core(), {
        kind: 'opened',
        at,
        sessionId,
        detail: { byOwner },
        dedupe: `opened:${sessionId}`
      }),
    openedBy: (ids: readonly string[]) => chatsOpenedBy(core(), ids),
    atPlace: (channel: string, threadTs: string, limit?: number) =>
      chatEventsAtPlace(core(), channel, threadTs, limit),
    closesSince: (since: number) => chatClosesSince(core(), since),
    prune: (now: number, days?: number | null): number => pruneChatEvents(core(), now, days)
  }
}

/** Tests: the next write prunes again. */
export function resetChatEventsPruneClock(): void {
  prunedAt = 0
}
