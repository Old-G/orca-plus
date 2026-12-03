// Router v3 T3 (owner 03.12): a Lead's work outlives a handover. Besides a handoff and a same-role Lead it
// launched, a Lead hands on its work when a plan names another Lead (the sweep's `session.plan` row
// `session.plan:lead-handover:<old>:<new>`) or when `orca hq reassign` gives its whole team to another
// Lead (`lead_handovers`, by its session id or thread address). Waitings and bound threads follow it.
import { liveChainOf, liveSessionOf } from './pulse-chat-chain'
import type { PulseCore } from './pulse-core'

const MAX_HOPS = 32
const LEADS = new Set(['lead', 'sublead'])

function roleOf(core: PulseCore, sessionId: string): string | null {
  const row = core.db.prepare('SELECT role FROM chat_roles WHERE session_id = ?').get(sessionId)
  return row ? String(row.role) : null
}

const PLAN_HANDOVER = 'session.plan:lead-handover:'

/** The chat `sessionId`'s work was handed over to (plan or whole-team reassign), newest first; null for none. */
export function handedOverTo(core: PulseCore, sessionId: string): string | null {
  const handover = handoverOf(core, sessionId)
  // Why: a Lead that got chats back from its successor after the handover leads again — also when they
  // came back to the chat that continued it (Codex 03.12 r2: A → B, A continued as A2, B → A2).
  return handover && !returned(core, handover, liveChainOf(core, sessionId)) ? handover.next : null
}

/** The newest handover out of `sessionId` (its id or address), whatever came back after it. */
function handoverOf(
  core: PulseCore,
  sessionId: string
): { next: string; at: number; plan: boolean } | null {
  const address = core.db
    .prepare('SELECT address FROM sessions WHERE session_id = ?')
    .get(sessionId)?.address
  const row = core.db
    .prepare(
      `SELECT next, at, plan FROM (
         SELECT ref_id AS next, at, 1 AS plan FROM journal
           WHERE kind = 'session.plan' AND session_id = ? AND ref_kind = 'session'
             AND ref_id IS NOT NULL AND dedupe_key = ? || ? || ':' || ref_id
         UNION ALL
         SELECT to_session_id AS next, at, 0 AS plan FROM lead_handovers WHERE from_lead IN (?, ?)
       ) WHERE next != ? ORDER BY at DESC LIMIT 1`
    )
    .get(
      sessionId,
      PLAN_HANDOVER,
      sessionId,
      sessionId,
      typeof address === 'string' && address ? address : sessionId,
      sessionId
    )
  return row ? { next: String(row.next), at: Number(row.at), plan: Number(row.plan) === 1 } : null
}

/**
 * The handover's successor moved chats back into `into` after it — a newer decision that cancels this
 * handover only (Codex 03.12 r3/r4: a return from an older successor leaves a newer handover in force).
 * Only a plan's: a whole-team handover holds until `orca hq reassign` clears it (moveChatLead, r5).
 */
function returned(
  core: PulseCore,
  handover: { next: string; at: number; plan: boolean },
  into: readonly string[]
): boolean {
  if (!handover.plan) {
    return false
  }
  const address = core.db
    .prepare('SELECT address FROM sessions WHERE session_id = ?')
    .get(handover.next)?.address
  return !!core.db
    .prepare(
      `SELECT 1 FROM chat_lead_moves WHERE at > ? AND from_lead IN (?, ?)
         AND to_session_id IN (${into.map(() => '?').join(', ')}) LIMIT 1`
    )
    .get(
      handover.at,
      handover.next,
      typeof address === 'string' && address ? address : handover.next,
      ...into
    )
}

/** The same-role Lead `sessionId` launched last, when it is a Lead: its successor. */
function launchedLeadOf(core: PulseCore, sessionId: string): string | null {
  const role = roleOf(core, sessionId)
  if (!role || !LEADS.has(role)) {
    return null
  }
  const next = core.db
    .prepare(
      "SELECT l.session_id FROM chat_links l JOIN chat_roles r ON r.session_id = l.session_id WHERE l.parent_session_id = ? AND l.via = 'launch' AND r.role = ? ORDER BY l.at DESC LIMIT 1"
    )
    .get(sessionId, role)
  return next ? String(next.session_id) : null
}

/**
 * The chat carrying a task on now: handoffs forward, a Lead's same-role Lead it launched (the newest),
 * and (router v3 T3) a plan's or a reassign's Lead handover, until none moves.
 */
export function liveChatOf(core: PulseCore, sessionId: string): string {
  let chain = liveChainOf(core, sessionId)
  let current = chain.at(-1) ?? sessionId
  const seen = new Set(chain)
  // Why: in a loop of launches and hand-backs (A → B → C → A), the newest recorded handover names who leads.
  let handedTo: { chat: string; at: number } | null = null
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    // Why a recorded handover first: a Lead it launched is weaker evidence (as hq-lead-of).
    // Why the whole chain (Codex 03.12): a Lead that handed its team on and was continued later keeps
    // the handover on its old id or address; the newest one along the chain wins.
    const handover = newestHandover(core, chain)
    const recorded = handover?.next ?? null
    const launched = recorded ? null : launchedLeadOf(core, current)
    // Why: a launched Lead that handed its work back to its launcher does not lead it.
    const next =
      recorded ?? (launched && handedOverTo(core, launched) !== current ? launched : null)
    if (!next) {
      break
    }
    const target = liveSessionOf(core, next)
    // Why the newest: the latest recorded handover in the loop is who leads now.
    if (handover && (!handedTo || handover.at >= handedTo.at)) {
      handedTo = { chat: target, at: handover.at }
    }
    if (seen.has(next) || seen.has(target)) {
      return handedTo?.chat ?? current
    }
    chain = liveChainOf(core, next)
    current = chain.at(-1) ?? target
    for (const id of chain) {
      seen.add(id)
    }
  }
  return current
}

function newestHandover(
  core: PulseCore,
  chain: readonly string[]
): { next: string; at: number; plan: boolean } | null {
  let newest: { next: string; at: number; plan: boolean } | null = null
  for (const id of chain) {
    const handover = handoverOf(core, id)
    if (handover && (!newest || handover.at >= newest.at)) {
      newest = handover
    }
  }
  // Why (Codex 03.12 r3): chats the newest handover's successor gave back into the chain cancel it.
  if (newest && returned(core, newest, chain)) {
    return null
  }
  // Why (Codex 03.12 r1): the newest handover decides; one into the chain itself moves nothing further.
  return newest && !chain.includes(newest.next) ? newest : null
}

/** Router v3 T3: where a work lived (its project and worktree), for the project's live chat; null for neither. */
export function placeOf(
  core: PulseCore,
  sessionId: string
): { project: string | null; worktreeId: string | null } | null {
  const row = core.db
    .prepare('SELECT project, worktree_id FROM sessions WHERE session_id = ?')
    .get(sessionId)
  const project = typeof row?.project === 'string' && row.project ? row.project : null
  const worktreeId =
    typeof row?.worktree_id === 'string' && row.worktree_id ? row.worktree_id : null
  return project || worktreeId ? { project, worktreeId } : null
}

/** The chat is closed (no tab to come back to). */
export function isClosed(core: PulseCore, sessionId: string): boolean {
  const row = core.db
    .prepare('SELECT state, closed_at FROM sessions WHERE session_id = ?')
    .get(sessionId)
  return !!row && (row.state === 'closed' || row.closed_at != null)
}
