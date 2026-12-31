import { chainBack } from './pulse-router-graph'
import { HQ_JOURNAL_ALL_ROOMS, HQ_JOURNAL_UNASSIGNED } from '../../../shared/hq-journal'
import { hqSameChainAddress } from '../../../shared/hq-chat-chain'
import type { HqChatRole } from '../../../shared/hq-chat-role'
import type { PulseCore } from './pulse-core'
import { liveChainOf, successorsOf, uniqueContinuation } from './pulse-chat-chain'
import { handoverRecorded, newestHandover, roleOf } from './pulse-router-succession'

export type ReportParent = { sessionId: string; at: number }
const LEAD_ROLES = new Set(['lead', 'sublead'])
/** `moved` — the chats whose move to another Lead gave this assignment. */
type Assignment = ReportParent & { continuesChain?: boolean; moved?: readonly string[] }

function continuesChain(core: PulseCore, link: Record<string, unknown>): boolean {
  const threadExists = (address: string) =>
    !!core.db.prepare('SELECT 1 FROM sessions WHERE address = ? LIMIT 1').get(address)
  if (
    !link.child_address ||
    !link.parent_address ||
    !hqSameChainAddress(String(link.child_address), String(link.parent_address), threadExists)
  ) {
    return false
  }
  // Why: a Lead's successor often has no role yet; only a chat with another role is the Lead's helper.
  const own = roleOf(core, String(link.session_id))
  const role = roleOf(core, String(link.parent_session_id))
  return !own || own === role || !LEAD_ROLES.has(role ?? '')
}

function assignment(core: PulseCore, child: string): Assignment | null {
  // Why INDEXED BY (T49): the UNION's order makes SQLite walk every handoff row by journal_by_ref.
  const before = core.db.prepare(
    `SELECT parent_session_id AS prev FROM sessions WHERE session_id = ? AND parent_session_id IS NOT NULL
     UNION SELECT ref_id AS prev FROM journal INDEXED BY journal_by_kind_session
       WHERE kind = 'session.handoff' AND session_id = ? AND ref_id IS NOT NULL`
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
      ? { sessionId: String(moved.to_session_id), at: Number(moved.at), moved: [...seen] }
      : null
  }
  const links = core.db
    .prepare(
      `SELECT l.session_id, l.parent_session_id, l.at, c.address AS child_address, p.address AS parent_address
         FROM chat_links l LEFT JOIN sessions c ON c.session_id = l.session_id
         LEFT JOIN sessions p ON p.session_id = l.parent_session_id
         WHERE l.session_id IN (${slots}) AND l.via = 'launch' AND l.parent_session_id NOT IN (${slots})
         GROUP BY l.parent_session_id, l.at`
    )
    .all(...seen, ...seen)
  if (links.length !== 1) {
    return null
  }
  // A top-level Lead launched as a replacement is not a worker of its predecessor.
  if (roleOf(core, child) === 'lead' || roleOf(core, current) === 'lead') {
    return null
  }
  return {
    sessionId: String(links[0].parent_session_id),
    at: Number(links[0].at),
    continuesChain: continuesChain(core, links[0])
  }
}

/** The assignment of the whole chain: a chat launched by the previous one of its task has that one's
 *  supervisor, or none. The previous chat is never it: it is finished, and a message would reopen it. */
function chainAssignment(core: PulseCore, child: string): Assignment | null {
  let top = assignment(core, child)
  const seen = new Set([child])
  while (top?.continuesChain) {
    if (seen.has(top.sessionId) || seen.size >= 32) {
      return null
    }
    seen.add(top.sessionId)
    const above = assignment(core, uniqueContinuation(core, top.sessionId) ?? top.sessionId)
    top = above && { ...above, at: Math.max(above.at, top.at) }
  }
  return top
}

/** The chats whose move to another Lead `child` goes by: its own, or that of an earlier chat of its task. */
export function movedChatsOf(core: PulseCore, child: string): readonly string[] {
  return chainAssignment(core, child)?.moved ?? []
}

export function supervisorSuccessor(core: PulseCore, start: string): string | null {
  const room = core.db.prepare('SELECT workspace FROM sessions WHERE session_id = ?')
  const target = room.get(start)?.workspace
  if (!target || target === HQ_JOURNAL_UNASSIGNED) {
    return null
  }
  let id = start
  const seen = new Set<string>()
  while (!seen.has(id) && seen.size < 32) {
    const live = uniqueContinuation(core, id)
    if (!live || seen.has(live) || room.get(live)?.workspace !== target) {
      return null
    }
    const chain = liveChainOf(core, id)
    for (const member of chain) {
      seen.add(member)
    }
    const next = newestHandover(core, chain)?.next
    if (!next) {
      return live
    }
    id = next
  }
  return null
}

/** The Lead a plan gives `thread`'s work to, unless a record already says who has it: a plan can be old. */
function plannedHeir(
  core: PulseCore,
  thread: readonly string[],
  seen: ReadonlySet<string>,
  planned: (sessionId: string) => string | null
): string | null {
  if (thread.some((id) => handoverRecorded(core, id))) {
    return null
  }
  const heir = thread.map(planned).findLast((id) => id !== null)
  const after = heir ? newestHandover(core, liveChainOf(core, heir))?.next : null
  return heir && !(after && seen.has(after)) ? heir : null
}

/**
 * HL1: every chat that had `start`'s work, oldest first, in groups: `start` with the chats that continue it,
 * then each Lead the work was handed to with those that continue that one. Null when two chats continue one.
 * `planned` names the Lead a plan gives the work to; it is asked only where no handover was ever recorded.
 */
export function workChain(
  core: PulseCore,
  start: string,
  planned?: (sessionId: string) => string | null
): string[][] | null {
  const threads = [[start]]
  const seen = new Set([start])
  while (seen.size < 32) {
    const thread = threads.at(-1) ?? []
    const heirs = successorsOf(core, thread.at(-1) ?? start).filter((id) => !seen.has(id))
    if (heirs.length > 1) {
      return null
    }
    const next =
      heirs[0] ??
      newestHandover(core, thread)?.next ??
      (planned ? plannedHeir(core, thread, seen, planned) : null)
    if (!next || seen.has(next)) {
      break
    }
    seen.add(next)
    if (heirs[0]) {
      thread.push(next)
    } else {
      threads.push([next])
    }
  }
  return threads
}

function directParent(core: PulseCore, child: string): ReportParent | null {
  const assigned = chainAssignment(core, child)
  if (!assigned) {
    return null
  }
  const room = core.db.prepare('SELECT workspace FROM sessions WHERE session_id = ?')
  const source = room.get(child)?.workspace
  const target = room.get(assigned.sessionId)?.workspace
  if (
    !source ||
    source === HQ_JOURNAL_UNASSIGNED ||
    (target !== source && target !== HQ_JOURNAL_ALL_ROOMS)
  ) {
    return null
  }
  const sessionId = supervisorSuccessor(core, assigned.sessionId)
  return sessionId ? { sessionId, at: assigned.at } : null
}

/** A later reassign can close a cycle even when the original launch graph was acyclic. */
export function reportParentOf(core: PulseCore, child: string): ReportParent | null {
  const first = directParent(core, child)
  const seen = new Set([child])
  for (let parent = first; parent; parent = directParent(core, parent.sessionId)) {
    if (seen.has(parent.sessionId) || seen.size >= 32) {
      return null
    }
    seen.add(parent.sessionId)
  }
  return first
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

export function leadOfChat(core: PulseCore, sessionId: string): string | null {
  const parent = reportParentOf(core, sessionId)
  if (parent) {
    return parent.sessionId
  }
  const chain = chainBack(core, sessionId)
  const marks = chain.map(() => '?').join(',')
  const moved = core.db
    .prepare(
      `SELECT to_session_id FROM chat_lead_moves WHERE session_id IN (${marks}) ORDER BY at DESC LIMIT 1`
    )
    .get(...chain)
  if (moved) {
    // A routing hint may precede the first sighting, but never override a rejected delegation.
    const id = String(moved.to_session_id ?? '')
    return id && !core.db.prepare('SELECT 1 FROM sessions WHERE session_id = ?').get(id) ? id : null
  }
  return null
}
