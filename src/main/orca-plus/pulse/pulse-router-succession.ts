// Router v3 T3 (owner 03.12): a Lead's work outlives a handover. Besides a handoff and a same-role Lead it
// launched, a Lead hands on its work when a plan names another Lead (the sweep's `session.plan` row
// `session.plan:lead-handover:<old>:<new>`) or when `orca hq reassign` gives its whole team to another
// Lead (`lead_handovers`, by its session id or thread address). Waitings and bound threads follow it.
import {
  hqChatLeadRoleFromAddress,
  hqLikelySameLeadWork,
  hqSameLeadTask
} from '../../../shared/hq-chat-role'
import { HQ_JOURNAL_ALL_ROOMS } from '../../../shared/hq-journal'
import { hqSessionClosed } from '../../../shared/hq-sessions'
import { heldAddressBy, liveChainOf, liveSessionOf } from './pulse-chat-chain'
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

/** Whether `sessionId`'s work was ever handed over on record, also when it came back since. */
export const handoverRecorded = (core: PulseCore, sessionId: string): boolean =>
  handoversOf(core, sessionId).length > 0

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
      `SELECT from_lead, to_session_id AS next, at FROM lead_handovers
         WHERE from_lead IN (?, ?) AND to_session_id != ? ORDER BY at DESC`
    )
    .all(sessionId, typeof address === 'string' && address ? address : sessionId, sessionId)
    .find(
      (row) =>
        String(row.from_lead) === sessionId ||
        heldAddressBy(core, sessionId, String(address), Number(row.at))
    )
  return [
    ...(plan ? [{ next: String(plan.next), at: Number(plan.at), plan: true }] : []),
    ...(team ? [{ next: String(team.next), at: Number(team.at), plan: false }] : [])
  ]
}

/**
 * The plan handover's successor (or its continuation) gave chats, or the whole work, back into `into` after
 * it (r3/r4: only that successor). Why the work too (22.12): a Lead with no open chat hands back no chats.
 */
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
  const names = from.map(() => '?').join(', ')
  const targets = into.map(() => '?').join(', ')
  const args = [handover.at, ...from, ...into]
  const back = ['chat_lead_moves', 'lead_handovers'].some((table) =>
    core.db
      .prepare(
        `SELECT 1 FROM ${table} WHERE at > ? AND from_lead IN (${names})
           AND to_session_id IN (${targets}) LIMIT 1`
      )
      .get(...args)
  )
  if (back) {
    return true
  }
  // Why the event log: a team the successor takes later drops its own `lead_handovers` row.
  try {
    return !!core.db
      .prepare(
        `SELECT 1 FROM chat_events WHERE kind = 'lead_handover' AND at > ?
           AND json_extract(detail, '$.fromLead') IN (${names}) AND session_id IN (${targets}) LIMIT 1`
      )
      .get(...args)
  } catch {
    // Its table may be missing (as in planLeadHandoverEvent): routing goes on without it.
    return false
  }
}

type LeadChat = { address: string | null; role: string; recorded: boolean }

/** A Lead's address and role, null for any other chat. A role not recorded is read from an HQ address. */
function leadChatOf(row: Record<string, unknown> | undefined): LeadChat | null {
  const address = typeof row?.address === 'string' ? row.address : null
  const role = row?.role
    ? String(row.role)
    : row?.workspace === HQ_JOURNAL_ALL_ROOMS
      ? hqChatLeadRoleFromAddress(address)
      : null
  return role && LEADS.has(role) ? { address, role, recorded: !!row?.role } : null
}

function leadChat(core: PulseCore, sessionId: string): LeadChat | null {
  const row = core.db
    .prepare('SELECT address, workspace FROM sessions WHERE session_id = ?')
    .get(sessionId)
  return leadChatOf({ ...row, role: roleOf(core, sessionId) })
}

/**
 * A launched Lead is its launcher's successor: one role, recorded for both, and the same task by its full
 * name. Why the full name (22.12): a Lead also launches Leads for other parts of its work and keeps its own.
 */
const succeeds = (core: PulseCore, from: LeadChat, to: LeadChat): boolean =>
  from.recorded &&
  to.recorded &&
  from.role === to.role &&
  !!from.address &&
  !!to.address &&
  hqSameLeadTask(
    from.address,
    to.address,
    (address) => !!core.db.prepare('SELECT 1 FROM sessions WHERE address = ? LIMIT 1').get(address)
  )

/** The same-role Leads `from` (`sessionId`) launched, newest first. */
function launchedLeadsOf(
  core: PulseCore,
  sessionId: string,
  from: LeadChat
): { chat: string; lead: LeadChat }[] {
  return core.db
    .prepare(
      `SELECT l.session_id, s.address, s.workspace, r.role FROM chat_links l
         LEFT JOIN sessions s ON s.session_id = l.session_id
         LEFT JOIN chat_roles r ON r.session_id = l.session_id
         WHERE l.parent_session_id = ? AND l.via = 'launch' ORDER BY l.at DESC`
    )
    .all(sessionId)
    .flatMap((row) => {
      const lead = leadChatOf(row)
      return lead?.role === from.role ? [{ chat: String(row.session_id), lead }] : []
    })
}

/** The Lead `sessionId` launched last for the same task, both roles recorded: its successor. */
function launchedLeadOf(core: PulseCore, sessionId: string): string | null {
  const from = leadChat(core, sessionId)
  return from
    ? (launchedLeadsOf(core, sessionId, from).find(({ lead }) => succeeds(core, from, lead))
        ?.chat ?? null)
    : null
}

/** The Lead whose work `sessionId` took over by being launched for it; the way back of `launchedLeadOf`. */
export function leadBefore(core: PulseCore, sessionId: string): string | null {
  const own = leadChat(core, sessionId)
  if (!own) {
    return null
  }
  const row = core.db
    .prepare("SELECT parent_session_id FROM chat_links WHERE session_id = ? AND via = 'launch'")
    .get(sessionId)
  const parent = row ? String(row.parent_session_id) : null
  const from = parent ? leadChat(core, parent) : null
  return from && succeeds(core, from, own) ? parent : null
}

/**
 * The chat carrying a task on now: handoffs forward, the newest Lead a Lead launched for the same task,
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

/** The HQ Lead that likely follows a closed HQ Lead: the last launched for like work, else the last. */
function likelyNextLead(core: PulseCore, sessionId: string): string | null {
  const inHq = (id: string): boolean =>
    core.db.prepare('SELECT workspace FROM sessions WHERE session_id = ?').get(id)?.workspace ===
    HQ_JOURNAL_ALL_ROOMS
  if (!inHq(sessionId)) {
    return null
  }
  const from = leadChat(core, sessionId)
  if (!from) {
    return null
  }
  const like = (a: LeadChat, b: LeadChat): boolean =>
    !!a.address && !!b.address && hqLikelySameLeadWork(a.address, b.address)
  const next = launchedLeadsOf(core, sessionId, from).filter(({ chat }) => inHq(chat))
  return (next.find(({ lead }) => like(from, lead)) ?? next[0])?.chat ?? null
}

/**
 * The open HQ Lead that likely carries `sessionId`'s work on when the recorded chain ends at a closed chat;
 * null when the recorded chat is open. Why apart from liveChatOf (22.12): an address or a launch alone is a
 * guess, so the router offers this chat for the owner's «Send» and nothing goes to it by itself.
 */
export function guessedLeadOf(core: PulseCore, sessionId: string): string | null {
  let current = liveChatOf(core, sessionId)
  const seen = new Set<string>()
  while (isClosed(core, current)) {
    seen.add(current)
    const next = likelyNextLead(core, current)
    current = next ? liveChatOf(core, next) : current
    if (seen.has(current)) {
      return null
    }
  }
  return seen.size > 0 ? current : null
}

export type HqChatToOpen = { sessionId: string; worktreeId: string | null; guessed: boolean }

/**
 * T8: what «Open chat» may show for `sessionId`, best first: the open chat its work goes on in, the likely
 * Lead (`guessed`), then the closed chats themselves — History can bring those back. Nothing is sent to any.
 */
export function chatsToOpen(core: PulseCore, sessionId: string): HqChatToOpen[] {
  const live = liveChatOf(core, sessionId)
  const guess = isClosed(core, live) ? guessedLeadOf(core, sessionId) : null
  return [...new Set([...(guess ? [guess] : []), live, sessionId])].map((id) => ({
    sessionId: id,
    worktreeId: placeOf(core, id)?.worktreeId ?? null,
    guessed: id === guess
  }))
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
export const isClosed = (core: PulseCore, sessionId: string): boolean =>
  chatOpen(core, sessionId) === false

/** Null: no record of the chat. */
export function chatOpen(core: PulseCore, sessionId: string): boolean | null {
  const row = core.db
    .prepare('SELECT state, closed_at FROM sessions WHERE session_id = ?')
    .get(sessionId)
  return row
    ? !hqSessionClosed({
        state: String(row.state),
        closedAt: row.closed_at == null ? null : Number(row.closed_at)
      })
    : null
}
