// Custom build (hq-request-ledger): where an answer goes when the asking chat handed its work on —
// the journal's `session.handoff` rows (session_id = the new chat, ref_id = the old one) and a
// session's parent link, followed forward to the last chat of the chain.
import type { HqChatContinuation } from '../../../shared/hq-chat-links'
import type { PulseCore } from './pulse-core'

const MAX_HOPS = 32

/** The chats that continued `sessionId`, newest handoff first. */
export function successorsOf(core: PulseCore, sessionId: string): string[] {
  // Custom build (c6b-cpu): INDEXED BY — without it SQLite walks every handoff row by
  // journal_by_kind_session (to feed the UNION's order), 117 µs a call against 3 µs, and HQ+ asks this for
  // every recent chat on every sessions read (1.6 s of the main thread a minute, 30.11).
  const rows = core.db
    .prepare(
      `SELECT session_id AS next FROM journal INDEXED BY journal_by_ref
         WHERE kind = 'session.handoff' AND ref_id = ? AND session_id IS NOT NULL
       UNION
       SELECT session_id AS next FROM sessions WHERE parent_session_id = ?`
    )
    .all(sessionId, sessionId)
  return rows.map((row) => String(row.next)).filter((next) => next !== sessionId)
}

/** The live end of the handoff chain that starts at `sessionId` (itself when nothing continued it).
 *  A fork — two chats continuing one — follows the most recently active one. */
export function liveSessionOf(core: PulseCore, sessionId: string): string {
  return liveChainOf(core, sessionId).at(-1) ?? sessionId
}

/** Router v3 (Codex 03.12): every chat from `sessionId` to the live end of its handoff chain, in order —
 *  a Lead handover recorded on an earlier chat of the chain still counts. */
export function liveChainOf(core: PulseCore, sessionId: string): string[] {
  const chain = [sessionId]
  const seen = new Set(chain)
  let current = sessionId
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const next = successorsOf(core, current).filter((id) => !seen.has(id))
    if (next.length === 0) {
      return chain
    }
    current = next.length === 1 ? next[0] : mostRecentlyActive(core, next)
    seen.add(current)
    chain.push(current)
  }
  return chain
}

function mostRecentlyActive(core: PulseCore, ids: readonly string[]): string {
  const marks = ids.map((id) => {
    const row = core.db
      .prepare('SELECT last_activity_at FROM sessions WHERE session_id = ?')
      .get(id)
    return { id, at: row ? Number(row.last_activity_at) : 0 }
  })
  marks.sort((a, b) => b.at - a.at)
  return marks[0].id
}

/**
 * Custom build (hq-handoff-once, owner 27.11): the chat that continued `sessionId` at or after `since`,
 * newest first; null when none did. One handoff, one new chat: whoever starts second asks this first.
 */
export function successorSince(core: PulseCore, sessionId: string, since: number): string | null {
  const row = core.db
    .prepare(
      `SELECT next, at FROM (
         SELECT session_id AS next, at FROM journal INDEXED BY journal_by_ref
           WHERE kind = 'session.handoff' AND ref_id = ? AND session_id IS NOT NULL AND at >= ?
         UNION
         SELECT session_id AS next, opened_at AS at FROM sessions
           WHERE parent_session_id = ? AND opened_at >= ?
       ) WHERE next != ? ORDER BY at DESC LIMIT 1`
    )
    .get(sessionId, since, sessionId, since, sessionId)
  return row ? String(row.next) : null
}

/** The recorded handoffs behind `sessionIds`, back to each chain's first chat; none past a chat that two
 *  chats continue, as nothing says which of them its words are for. */
export function handoffsBehind(
  core: PulseCore,
  sessionIds: readonly string[]
): HqChatContinuation[] {
  const parent = core.db.prepare('SELECT parent_session_id AS up FROM sessions WHERE session_id=?')
  const steps = new Map<string, string>()
  for (const start of sessionIds) {
    let id = start
    for (let hop = 0; hop < MAX_HOPS && !steps.has(id); hop += 1) {
      const up = parent.get(id)?.up
      if (typeof up !== 'string' || up === id || successorsOf(core, up).length !== 1) {
        break
      }
      steps.set(id, up)
      id = up
    }
  }
  return [...steps].map(([sessionId, fromSessionId]) => ({ sessionId, fromSessionId }))
}

/** `sessionId` and the chats it continues, back to the first. */
export function lineOf(core: PulseCore, sessionId: string): string[] {
  // Why INDEXED BY (T49): the UNION's order makes SQLite walk every handoff row by journal_by_ref.
  const before = core.db.prepare(
    `SELECT parent_session_id AS prev FROM sessions WHERE session_id = ? AND parent_session_id IS NOT NULL
     UNION SELECT ref_id AS prev FROM journal INDEXED BY journal_by_kind_session
       WHERE kind = 'session.handoff' AND session_id = ? AND ref_id IS NOT NULL`
  )
  const line = [sessionId]
  while (line.length < MAX_HOPS) {
    const prev = before.get(line.at(-1) ?? '', line.at(-1) ?? '')?.prev
    if (typeof prev !== 'string' || line.includes(prev)) {
      break
    }
    line.push(prev)
  }
  return line
}

/**
 * HL1: what is recorded under `name` is about `sessionId`'s work. A session id names its chat and those before
 * and after it. An address (rows written before 31.12) names a chat only while all chats on it are of one line.
 */
export function namesChat(core: PulseCore, name: string, sessionId: string): boolean {
  if (name === sessionId) {
    return true
  }
  const line = lineOf(core, sessionId)
  if (!name.includes('/')) {
    return line.includes(name) || lineOf(core, name).includes(sessionId)
  }
  const on = core.db.prepare('SELECT session_id FROM sessions WHERE address = ?').all(name)
  const first = line.at(-1)
  return on.length > 0 && on.every((row) => lineOf(core, String(row.session_id)).at(-1) === first)
}

/** Delivery cannot use the activity tie-breaker of the history view. */
export function uniqueContinuation(core: PulseCore, start: string): string | null {
  const get = core.db.prepare('SELECT workspace FROM sessions WHERE session_id=?')
  const room = get.get(start)?.workspace
  const seen = new Set<string>()
  let id = start
  while (!seen.has(id) && seen.size < MAX_HOPS) {
    seen.add(id)
    if (id !== start && (!room || get.get(id)?.workspace !== room)) {
      return null
    }
    const next = successorsOf(core, id)
    if (!next.length) {
      return id
    }
    if (next.length > 1) {
      return null
    }
    id = next[0]
  }
  return null
}
