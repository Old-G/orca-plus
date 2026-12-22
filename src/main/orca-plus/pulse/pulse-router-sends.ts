// Custom build (router not-mine loop, owner 02.12): every chat the router sent a message to by itself (send
// first, the runner-up after «не моё») and that chat's refusal, kept apart from the card. A card's own record
// lives in its bell item, which stops changing once the owner handles it; the router read that frozen card
// every half minute and sent one message to the same chat 34 times (01.12). This table is what the router
// trusts instead: a chat that got a message never gets it again, and a message goes to at most a few chats.
import { AI_MARKS_TABLE, aiMarksApi } from './pulse-ai-marks'
import { appendChatEvent } from './pulse-chat-events'
import type { PulseCore } from './pulse-core'

/** Part of ROUTER_TABLES (created on every open, no version bump). */
export const ROUTER_SENDS_TABLE = `
CREATE TABLE IF NOT EXISTS router_sends (
  key TEXT NOT NULL,
  chat TEXT NOT NULL,
  at INTEGER NOT NULL,
  refused_at INTEGER,
  reason TEXT,
  PRIMARY KEY (key, chat)
);
CREATE INDEX IF NOT EXISTS router_sends_by_chat ON router_sends(chat, at);
`.concat(AI_MARKS_TABLE) // Owner 09.12: which chat has which Slack message (🤖, ✅).

/** One send of a message to a chat, and the chat's «не моё» when it answered so. */
export type RouterSend = {
  chat: string
  at: number
  refusedAt: number | null
  reason: string | null
}

/** A send the router made; a second send of the same message to the same chat keeps the first row. */
export function recordRouterSend(core: PulseCore, key: string, chat: string, at: number): void {
  core.db
    .prepare('INSERT OR IGNORE INTO router_sends (key, chat, at) VALUES (?, ?, ?)')
    .run(key, chat, at)
  appendRouterSendEvent(core, key, chat, at)
}

/** Router v4 T2: the send in the chat event log; dedupe keeps one per message and chat, as the table does. */
function appendRouterSendEvent(core: PulseCore, key: string, chat: string, at: number): void {
  appendChatEvent(core, {
    kind: 'router_send',
    at,
    sessionId: chat,
    ref: key,
    dedupe: `router_send:${key}:${chat}`
  })
}

/** The chat's «не моё» for this message; the first one stays. */
export function recordRouterRefusal(
  core: PulseCore,
  key: string,
  chat: string,
  at: number,
  reason: string
): void {
  const refused = core.db
    .prepare(
      'INSERT INTO router_sends (key, chat, at, refused_at, reason) VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT (key, chat) DO UPDATE SET refused_at = excluded.refused_at, reason = excluded.reason ' +
        'WHERE router_sends.refused_at IS NULL'
    )
    .run(key, chat, at, at, reason)
  if (refused.changes === 0) {
    return
  }
  appendChatEvent(core, {
    kind: 'router_refusal',
    at,
    sessionId: chat,
    ref: key,
    detail: { reason },
    dedupe: `router_refusal:${key}:${chat}:${at}`
  })
}

/** Every send of this message, oldest first. */
export function routerSendsOf(core: PulseCore, key: string): RouterSend[] {
  const rows = core.db
    .prepare(
      'SELECT chat, at, refused_at, reason FROM router_sends WHERE key = ? ORDER BY at, rowid'
    )
    .all(key) as { chat: string; at: number; refused_at: number | null; reason: string | null }[]
  return rows.map((row) => ({
    chat: row.chat,
    at: row.at,
    refusedAt: row.refused_at,
    reason: row.reason
  }))
}

/** The message the router last sent to this chat at or before `at` (its key); null when none is recorded. */
export function routerLastSendTo(core: PulseCore, chat: string, at: number): string | null {
  const row = core.db
    .prepare(
      'SELECT key FROM router_sends WHERE chat = ? AND at <= ? ORDER BY at DESC, rowid DESC LIMIT 1'
    )
    .get(chat, at) as { key: string } | undefined
  return row?.key ?? null
}

/**
 * Owner 09.12: the chat the router itself sent this Slack message to, null when it sent it nowhere — read
 * before a person's answer is passed to the chat that waits, so one message never reaches two chats.
 * router_sends decides when it has the message (a refused send does not count); else the chat event log's
 * `router_send` (a full-auto send of the old build), else the router log's auto row that ended `auto`/`sent`. `channel` null: the message is matched by its ts.
 */
export function routerSentMessage(
  core: PulseCore,
  channel: string | null,
  ts: string
): string | null {
  const exact = channel ? `slack:${channel}:${ts}` : null
  const loose = `slack:%:${ts}`
  // Why (Codex 09.12): the owner's word on the card outweighs the send — Cancel means no chat has it,
  // «Wrong chat» means the chat he picked has it (a new chat is not known by id: none).
  const owner = core.db
    .prepare(
      'SELECT outcome, reason, chosen FROM router_log WHERE key = ? OR (? IS NULL AND key LIKE ?) LIMIT 1'
    )
    .get(exact, exact, loose) as
    | { outcome: string | null; reason: string | null; chosen: string | null }
    | undefined
  if (owner?.outcome === 'cancelled') {
    return null
  }
  if (owner?.reason === 'wrong-chat') {
    return owner.chosen && owner.chosen !== 'new' ? owner.chosen : null
  }
  const sends = core.db
    .prepare(
      'SELECT chat, refused_at FROM router_sends WHERE (key = ? OR (? IS NULL AND key LIKE ?)) ' +
        'ORDER BY at DESC, rowid DESC'
    )
    .all(exact, exact, loose) as { chat: string; refused_at: number | null }[]
  // Why: when the table has the message, it alone says who has it — a chat that answered «не моё» does not.
  if (sends.length > 0) {
    return sends.find((send) => send.refused_at === null)?.chat ?? null
  }
  const event = core.db
    .prepare(
      "SELECT session_id AS chat FROM chat_events WHERE kind = 'router_send' AND session_id IS NOT NULL " +
        'AND (ref = ? OR (? IS NULL AND ref LIKE ?)) ORDER BY at DESC, id DESC LIMIT 1'
    )
    .get(exact, exact, loose) as { chat: string } | undefined
  if (event) {
    return event.chat
  }
  const logged = core.db
    .prepare(
      "SELECT chosen FROM router_log WHERE auto = 1 AND outcome IN ('auto', 'sent') AND chosen IS NOT NULL " +
        'AND (key = ? OR (? IS NULL AND key LIKE ?)) LIMIT 1'
    )
    .get(exact, exact, loose) as { chosen: string } | undefined
  return logged?.chosen ?? null
}

/** Whether the log still waits for this card's outcome: only then a send by itself can be written there. */
export function routeStillOpen(core: PulseCore, key: string): boolean {
  return (
    core.db
      .prepare('SELECT 1 FROM router_log WHERE key = ? AND outcome IS NULL AND chosen IS NULL')
      .get(key) !== undefined
  )
}

/** A suggestion or a router-initiated send does not confirm a chat for the next message. */
export function routerOwnerChoice(core: PulseCore, key: string): string | null {
  const row = core.db
    .prepare(`SELECT chosen,outcome,chosen_at,
      outcome IN ('sent','other') AND (auto=0 OR reason IN ('ok','wrong-chat')) AS confirmed
      FROM router_log WHERE key=?`)
    .get(key)
  if (row?.outcome === 'cancelled' || row?.outcome === 'skipped') {
    return null
  }
  let target = row?.confirmed === 1 && typeof row.chosen === 'string' ? row.chosen : null
  const place = /^slack:([^:]+):([^:]+)$/.exec(key)
  if (place) {
    // The log keeps the first decision. Active owner marks track subsequent changes.
    const marks = core.db
      .prepare('SELECT chat,via,at,off_at,done_at FROM slack_ai_marks WHERE channel=? AND ts=?')
      .all(place[1], place[2])
    if (marks.length) {
      const active = marks.filter((mark) => mark.off_at === null && mark.done_at === null)
      const [current] = active
      if (active.length !== 1 || typeof current.chat !== 'string') {
        return null
      }
      if (current.via === 'owner') {
        if (target && current.chat !== target && Number(current.at) < Number(row?.chosen_at)) {
          return null
        }
        target = current.chat
      } else if (current.chat !== target || marks.some((mark) => mark.via === 'owner')) {
        return null
      }
    }
  }
  if (!target || target === 'new') {
    return null
  }
  const refused = core.db
    .prepare('SELECT 1 FROM router_sends WHERE key=? AND chat=? AND refused_at IS NOT NULL')
    .get(key, target)
  return refused ? null : target
}

/** Codex r3: the log says the card ended elsewhere than `chat` — the owner cancelled it or his reroute
 *  («Wrong chat», another chat) chose another one — so a stale `sent.done` on the card is not his word. */
export function routerEndedElsewhere(core: PulseCore, key: string, chat: string): boolean {
  const row = core.db.prepare('SELECT chosen, outcome FROM router_log WHERE key = ?').get(key) as
    | { chosen: string | null; outcome: string | null }
    | undefined
  return !!row && (row.outcome === 'cancelled' || (row.chosen !== null && row.chosen !== chat))
}

export function routerSendsApi(core: () => PulseCore) {
  return {
    ...aiMarksApi(core),
    ownerChoice: (key: string): string | null => routerOwnerChoice(core(), key),
    routeStillOpen: (key: string): boolean => routeStillOpen(core(), key),
    sends: (key: string): RouterSend[] => routerSendsOf(core(), key),
    recordSend: (key: string, chat: string, at: number): void =>
      recordRouterSend(core(), key, chat, at),
    recordRefusal: (key: string, chat: string, at: number, reason: string): void =>
      recordRouterRefusal(core(), key, chat, at, reason),
    lastSendTo: (chat: string, at: number): string | null => routerLastSendTo(core(), chat, at),
    sentMessage: (channel: string | null, ts: string): string | null =>
      routerSentMessage(core(), channel, ts),
    endedElsewhere: (key: string, chat: string): boolean => routerEndedElsewhere(core(), key, chat)
  }
}
