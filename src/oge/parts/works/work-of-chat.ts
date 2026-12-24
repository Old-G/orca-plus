import type { OgeTx } from '../../store/oge-tx'
import { chainOf, earlierOf, originOf } from './work-chain'

/** By what record the work was found; `own` — by none, the chat is its own work. */
export type WorkVia = 'lock' | 'lead' | 'plan' | 'handoff' | 'moved' | 'launch' | 'own'
export type FoundWork = { work: string; via: WorkVia }

// Why two: a lead's worker and that worker's helper. Deeper, a brain chat's whole tree would be one work.
const LAUNCH_LEVELS = 2

const STRENGTH: Record<WorkVia, number> = {
  lock: 4,
  lead: 4,
  plan: 3,
  handoff: 3,
  moved: 3,
  launch: 2,
  own: 1
}
export const isWeaker = (via: WorkVia, than: WorkVia): boolean => STRENGTH[via] < STRENGTH[than]

/** `chat:…`, `thread:…`, `wait:…`: no plan behind it, so there is no `work` row either. */
export const isOwnWork = (work: string): boolean => /^(?:chat|thread|wait|approval):/.test(work)

/** The work this very chat has taken a row of, or leads. `at`: which one, when it led or did several. */
function taken(tx: OgeTx, chat: string, at: number | null): FoundWork | null {
  const when = at ?? Number.MAX_SAFE_INTEGER
  const lock = tx.all(
    'SELECT work_id FROM works_lock WHERE chat = ? ORDER BY at <= ? DESC, ABS(at - ?), work_id LIMIT 1',
    chat,
    when,
    when
  )[0]
  if (lock) {
    return { work: String(lock.work_id), via: 'lock' }
  }
  const lead = tx.all(
    `SELECT work_id FROM works_lead WHERE chat = ?1
     ORDER BY COALESCE(since, 0) <= ?2 AND COALESCE(until, 9e15) >= ?2 DESC, steps, since DESC, work_id LIMIT 1`,
    chat,
    when
  )[0]
  if (lead) {
    return { work: String(lead.work_id), via: 'lead' }
  }
  return null
}

/** The work whose plan lists this chat. */
function listed(tx: OgeTx, chat: string, at: number | null): FoundWork | null {
  const plans = tx
    .all(
      `SELECT p.work_id, w.created_at FROM works_in_plan p JOIN work w ON w.id = p.work_id WHERE p.chat = ?
       ORDER BY w.created_at DESC, p.work_id`,
      chat
    )
    .map((row) => ({ work: String(row.work_id), at: Number(row.created_at) }))
  if (plans.length > 1) {
    // Why: a plan's card lists every chat its lead launched, also for the lead's other plan.
    const origin = originOf(tx, chat)
    const launcher = origin?.launchedBy
      ? (taken(tx, origin.launchedBy, origin.at) ?? listed(tx, origin.launchedBy, origin.at))
      : null
    const same = plans.find((plan) => plan.work === launcher?.work)
    const before = plans.find((plan) => plan.at <= (origin?.at ?? at ?? Number.MAX_SAFE_INTEGER))
    return { work: (same ?? before ?? plans[0]!).work, via: 'plan' }
  }
  return plans[0] ? { work: plans[0].work, via: 'plan' } : null
}

/** Is the chat on this plan's card only because a chat of the plan launched it? */
function onlyLaunched(tx: OgeTx, chat: string, work: string): boolean {
  const launcher = originOf(tx, earlierOf(tx, chat).at(-1)!)?.launchedBy
  return (
    !!launcher &&
    tx.all(
      `SELECT 1 FROM works_in_plan WHERE chat = ?1 AND work_id = ?2
       UNION SELECT 1 FROM works_lead WHERE chat = ?1 AND work_id = ?2`,
      launcher,
      work
    ).length > 0
  )
}

function found(tx: OgeTx, chat: string, at: number | null, levels: number): FoundWork | null {
  const own = taken(tx, chat, at)
  if (own) {
    return own
  }
  const chain = chainOf(tx, chat)
  const move = tx.all(
    `SELECT lead, at FROM works_move WHERE chat IN (SELECT value FROM json_each(?)) AND at <= ?
     ORDER BY at DESC LIMIT 1`,
    JSON.stringify(chain),
    at ?? Number.MAX_SAFE_INTEGER
  )[0]
  if (move?.lead && levels > 0) {
    // Why before the plan: a plan's card goes on listing a chat its lead launched and then gave away.
    const work = found(tx, String(move.lead), Number(move.at), 0)
    if (work) {
      return { ...work, via: 'moved' }
    }
  }
  for (const id of chain) {
    const work = taken(tx, id, at) ?? listed(tx, id, at)
    const givenAway = move && !move.lead && work?.via === 'plan' && onlyLaunched(tx, id, work.work)
    if (work && !givenAway) {
      return id === chat ? work : { ...work, via: 'handoff' }
    }
  }
  if (move) {
    return null // moved to no lead, or to one without a work: whoever launched it no longer counts
  }
  const origin = originOf(tx, earlierOf(tx, chat).at(-1)!)
  if (!origin?.launchedBy || levels === 0 || chain.includes(origin.launchedBy)) {
    return null
  }
  const work = found(tx, origin.launchedBy, origin.at, levels - 1)
  return work && { ...work, via: 'launch' }
}

/** The chat's work now, or at the moment `at`: by a record on it, on its handoff chain, on its lead; else its own. */
export function resolveWork(tx: OgeTx, chat: string, at: number | null = null): FoundWork {
  return (
    found(tx, chat, at, LAUNCH_LEVELS) ?? {
      work: `chat:${earlierOf(tx, chat).at(-1)!}`,
      via: 'own'
    }
  )
}
