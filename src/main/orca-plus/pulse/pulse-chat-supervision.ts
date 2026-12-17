import { chainBack, liveChatOf } from './pulse-router-graph'
import { HQ_JOURNAL_ALL_ROOMS, HQ_JOURNAL_UNASSIGNED } from '../../../shared/hq-journal'
import type { HqChatRole } from '../../../shared/hq-chat-role'
import type { PulseCore } from './pulse-core'
import { uniqueContinuation } from './pulse-chat-chain'
import { handedOverTo, roleOf } from './pulse-router-succession'

export type ReportParent = { sessionId: string; at: number }

function assignment(core: PulseCore, child: string): ReportParent | null {
  const before = core.db.prepare(
    `SELECT parent_session_id AS prev FROM sessions WHERE session_id = ? AND parent_session_id IS NOT NULL
     UNION SELECT ref_id AS prev FROM journal WHERE kind = 'session.handoff' AND session_id = ? AND ref_id IS NOT NULL`
  )
  const seen = new Set<string>()
  let current = child
  while (!seen.has(current) && seen.size < 32) {
    seen.add(current)
    const prev = before.all(current, current)
    if (!prev.length) {
      break
    }
    if (prev.length !== 1) {
      return null
    }
    current = String(prev[0].prev)
  }
  if (seen.size >= 32 || uniqueContinuation(core, current) !== child) {
    return null
  }
  const slots = [...seen].map(() => '?').join(',')
  const moved = core.db
    .prepare(
      `SELECT to_session_id, at FROM chat_lead_moves WHERE session_id IN (${slots}) ORDER BY at DESC LIMIT 1`
    )
    .get(...seen)
  if (moved) {
    return moved.to_session_id
      ? { sessionId: String(moved.to_session_id), at: Number(moved.at) }
      : null
  }
  const links = core.db
    .prepare(
      `SELECT DISTINCT parent_session_id, at FROM chat_links WHERE session_id IN (${slots}) AND via='launch'`
    )
    .all(...seen)
  if (links.length !== 1) {
    return null
  }
  // A top-level Lead launched as a replacement is not a worker of its predecessor.
  if (roleOf(core, child) === 'lead' || roleOf(core, current) === 'lead') {
    return null
  }
  return { sessionId: String(links[0].parent_session_id), at: Number(links[0].at) }
}

/** Only a delegation or explicit reassignment authorizes reports. A message alone does not. */
export function reportParentOf(core: PulseCore, child: string): ReportParent | null {
  const assigned = assignment(core, child)
  if (!assigned) {
    return null
  }
  const room = core.db.prepare('SELECT workspace FROM sessions WHERE session_id = ?')
  const source = room.get(child)?.workspace
  const target = room.get(assigned.sessionId)?.workspace
  if (
    !target ||
    !source ||
    target === HQ_JOURNAL_UNASSIGNED ||
    (target !== source && target !== HQ_JOURNAL_ALL_ROOMS)
  ) {
    return null
  }
  let id = assigned.sessionId
  const seen = new Set([child])
  while (!seen.has(id) && seen.size < 32) {
    seen.add(id)
    const live = uniqueContinuation(core, id)
    if (!live || live === child || room.get(live)?.workspace !== target) {
      return null
    }
    const next = handedOverTo(core, id) ?? (live !== id ? handedOverTo(core, live) : null)
    if (!next) {
      return { sessionId: live, at: assigned.at }
    }
    id = next
  }
  return null
}

/** Leadership within the open team never changes a launch role or creates a same-role handover. */
export function chatCoordinators(
  core: PulseCore,
  sessions: readonly string[]
): Map<string, HqChatRole> {
  const open = new Set(sessions)
  const parents = new Map<string, string>()
  for (const id of open) {
    const parent = reportParentOf(core, id)
    if (parent && open.has(parent.sessionId)) {
      parents.set(id, parent.sessionId)
    }
  }
  const roles = new Map<string, HqChatRole>()
  for (const id of new Set(parents.values())) {
    const role = roleOf(core, id)
    roles.set(
      id,
      role === 'lead' || role === 'sublead' ? role : parents.has(id) || role ? 'sublead' : 'lead'
    )
  }
  return roles
}

const LEAD_ROLES = new Set(['lead', 'sublead'])
/** The Lead of a chat now: an `orca hq reassign` move first, else the Lead that launched or briefed it
 *  (on any chat of its handoff chain), followed to that Lead's live successor. */
export function leadOfChat(core: PulseCore, sessionId: string): string | null {
  const chain = chainBack(core, sessionId)
  const marks = [...chain].map(() => '?').join(',')
  const moved = core.db
    .prepare(
      `SELECT to_session_id FROM chat_lead_moves WHERE session_id IN (${marks}) ` +
        'ORDER BY at DESC LIMIT 1'
    )
    .get(...chain)
  if (moved) {
    return typeof moved.to_session_id === 'string' && moved.to_session_id
      ? liveChatOf(core, moved.to_session_id)
      : null
  }
  const links = core.db
    .prepare(
      `SELECT parent_session_id FROM chat_links WHERE session_id IN (${marks}) ORDER BY at DESC`
    )
    .all(...chain)
    .map((row) => String(row.parent_session_id))
  const lead = links.find((parent) => LEAD_ROLES.has(roleOf(core, parent) ?? ''))
  return lead
    ? liveChatOf(core, lead)
    : links.length
      ? (reportParentOf(core, sessionId)?.sessionId ?? null)
      : null
}
