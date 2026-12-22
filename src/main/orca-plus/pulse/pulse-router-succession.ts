// Router v3 T3 (owner 03.12): a Lead's work outlives a handover. Besides a handoff and a same-role Lead it
// launched, a Lead hands on its work when a plan names another Lead (the sweep's `session.plan` row
// `session.plan:lead-handover:<old>:<new>`) or when `orca hq reassign` gives its whole team to another
// Lead (`lead_handovers`, by its session id or thread address). Waitings and bound threads follow it.
import { hqChatLeadRoleFromAddress, hqSameLeadWork } from '../../../shared/hq-chat-role'
import { HQ_JOURNAL_ALL_ROOMS } from '../../../shared/hq-journal'
import { hqSessionClosed } from '../../../shared/hq-sessions'
import { liveChainOf, liveSessionOf } from './pulse-chat-chain'
import type { PulseCore } from './pulse-core'

const MAX_HOPS = 32
const LEADS = new Set(['lead', 'sublead'])

export function roleOf(core: PulseCore, sessionId: string): string | null {
  const row = core.db.prepare('SELECT role FROM chat_roles WHERE session_id = ?').get(sessionId)
  return row ? String(row.role) : null
}

const PLAN_HANDOVER = 'session.plan:lead-handover:'

type Handover = { next: string; at: number; plan: boolean }

/** The chat `sessionId`'s work was handed over to (plan or whole-team reassign), newest first; null for none. */
export function handedOverTo(core: PulseCore, sessionId: string): string | null {
  // Why (Codex 03.12 r2): chats can come back to the chat that continued it (A → B, A continued as A2, B → A2).
  return liveHandover(core, [sessionId], liveChainOf(core, sessionId))?.next ?? null
}

/**
 * The handover in force out of `from` (ids of one chain): the newest plan's, unless its successor gave chats
 * back into `into` after it, or the newest whole-team one, whichever is newer.
 * Why a returned plan does not fall back to an older plan (Codex 03.12 r3): the return is the newer decision.
 * Why a whole-team handover outlives a return (r5/r6): `orca hq reassign` clears it on a real return
 * (moveChatLead); one still recorded holds, also next to a plan row for the same move.
 */
function liveHandover(
  core: PulseCore,
  from: readonly string[],
  into: readonly string[]
): Handover | null {
  let plan: Handover | null = null
  let team: Handover | null = null
  for (const id of from) {
    for (const handover of handoversOf(core, id)) {
      const slot = handover.plan ? plan : team
      if (!slot || handover.at >= slot.at) {
        if (handover.plan) {
          plan = handover
        } else {
          team = handover
        }
      }
    }
  }
  const planInForce = plan && !returned(core, plan, into) ? plan : null
  if (planInForce && team) {
    return planInForce.at > team.at ? planInForce : team
  }
  return planInForce ?? team
}

/** The newest plan handover and the newest whole-team handover out of `sessionId` (its id or address). */
function handoversOf(core: PulseCore, sessionId: string): Handover[] {
  const address = core.db
    .prepare('SELECT address FROM sessions WHERE session_id = ?')
    .get(sessionId)?.address
  const plan = core.db
    .prepare(
      `SELECT ref_id AS next, at FROM journal
         WHERE kind = 'session.plan' AND session_id = ? AND ref_kind = 'session'
           AND ref_id IS NOT NULL AND dedupe_key = ? || ? || ':' || ref_id AND ref_id != ?
         ORDER BY at DESC LIMIT 1`
    )
    .get(sessionId, PLAN_HANDOVER, sessionId, sessionId)
  const team = core.db
    .prepare(
      `SELECT to_session_id AS next, at FROM lead_handovers
         WHERE from_lead IN (?, ?) AND to_session_id != ? ORDER BY at DESC LIMIT 1`
    )
    .get(sessionId, typeof address === 'string' && address ? address : sessionId, sessionId)
  return [
    ...(plan ? [{ next: String(plan.next), at: Number(plan.at), plan: true }] : []),
    ...(team ? [{ next: String(team.next), at: Number(team.at), plan: false }] : [])
  ]
}

/** The plan handover's successor (or its continuation) moved chats back into `into` after it (r3/r4: only that successor). */
function returned(core: PulseCore, handover: Handover, into: readonly string[]): boolean {
  // Why (Codex 04.12): B continued as B2 gives chats back as B2, by id or address.
  const sources = new Set<string>()
  for (const id of liveChainOf(core, handover.next)) {
    sources.add(id)
    const address = core.db
      .prepare('SELECT address FROM sessions WHERE session_id = ?')
      .get(id)?.address
    if (typeof address === 'string' && address) {
      sources.add(address)
    }
  }
  const from = [...sources]
  return !!core.db
    .prepare(
      `SELECT 1 FROM chat_lead_moves WHERE at > ? AND from_lead IN (${from.map(() => '?').join(', ')})
         AND to_session_id IN (${into.map(() => '?').join(', ')}) LIMIT 1`
    )
    .get(handover.at, ...from, ...into)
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

/** The HQ Lead `sessionId` launched last whose address names the same work, its role recorded or not. */
function launchedLeadByAddress(core: PulseCore, sessionId: string): string | null {
  const own = core.db
    .prepare('SELECT address FROM sessions WHERE session_id = ? AND workspace = ?')
    .get(sessionId, HQ_JOURNAL_ALL_ROOMS)?.address
  if (typeof own !== 'string') {
    return null
  }
  const role = roleOf(core, sessionId) ?? hqChatLeadRoleFromAddress(own)
  if (!role || !LEADS.has(role)) {
    return null
  }
  const next = core.db
    .prepare(
      `SELECT l.session_id, s.address, r.role FROM chat_links l
         JOIN sessions s ON s.session_id = l.session_id
         LEFT JOIN chat_roles r ON r.session_id = l.session_id
         WHERE l.parent_session_id = ? AND l.via = 'launch' AND s.workspace = ? ORDER BY l.at DESC`
    )
    .all(sessionId, HQ_JOURNAL_ALL_ROOMS)
    .find((row) => {
      const address = typeof row.address === 'string' ? row.address : ''
      const itsRole = row.role ? String(row.role) : hqChatLeadRoleFromAddress(address)
      return itsRole === role && hqSameLeadWork(own, address)
    })
  return next ? String(next.session_id) : null
}

/**
 * The open HQ Lead that likely carries `sessionId`'s work on when the recorded chain ends at a closed chat;
 * null when the recorded chat is open. Why apart from liveChatOf (22.12): an address and a launch are a
 * guess, so the router offers this chat for the owner's «Send» and nothing goes to it by itself.
 */
export function guessedLeadOf(core: PulseCore, sessionId: string): string | null {
  let current = liveChatOf(core, sessionId)
  const seen = new Set<string>()
  while (isClosed(core, current)) {
    seen.add(current)
    const next = launchedLeadByAddress(core, current)
    current = next ? liveChatOf(core, next) : current
    if (seen.has(current)) {
      return null
    }
  }
  return seen.size > 0 ? current : null
}

export function newestHandover(core: PulseCore, chain: readonly string[]): Handover | null {
  const newest = liveHandover(core, chain, chain)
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
  return (
    !!row &&
    hqSessionClosed({
      state: String(row.state),
      closedAt: row.closed_at == null ? null : Number(row.closed_at)
    })
  )
}
