import type { OgeTx } from '../../store/oge-tx'
import { chainOf, earlierOf, originOf } from './work-chain'

/** By what record the work was found; `own` — by none, the chat is its own work. */
export type WorkVia = 'lock' | 'lead' | 'plan' | 'handoff' | 'moved' | 'launch' | 'own'
export type FoundWork = { work: string; via: WorkVia }

// Why two: a lead's worker and that worker's helper. Deeper, a brain chat's whole tree would be one work.
const LAUNCH_LEVELS = 2

export const STRENGTH: Record<WorkVia, number> = {
  lock: 4,
  lead: 4,
  plan: 3,
  handoff: 3,
  moved: 3,
  launch: 2,
  own: 1
}

/** `chat:…`, `thread:…`, `wait:…`: no plan behind it, so there is no `work` row either. */
export const isOwnWork = (work: string): boolean => /^(?:chat|thread|wait|approval):/.test(work)

/** The work a record names this very chat for. `at`: which one, when it led or did several. */
function named(tx: OgeTx, chat: string, at: number | null): FoundWork | null {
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
    const launcher = origin?.launchedBy ? named(tx, origin.launchedBy, origin.at) : null
    const same = plans.find((plan) => plan.work === launcher?.work)
    const before = plans.find((plan) => plan.at <= (origin?.at ?? when))
    return { work: (same ?? before ?? plans[0]!).work, via: 'plan' }
  }
  return plans[0] ? { work: plans[0].work, via: 'plan' } : null
}

function found(tx: OgeTx, chat: string, at: number | null, levels: number): FoundWork | null {
  const chain = chainOf(tx, chat)
  for (const id of chain) {
    const work = named(tx, id, at)
    if (work) {
      return id === chat ? work : { ...work, via: 'handoff' }
    }
  }
  const moves = tx.all(
    `SELECT lead, at FROM works_move WHERE chat IN (SELECT value FROM json_each(?)) ORDER BY at DESC LIMIT 1`,
    JSON.stringify(chain)
  )
  if (moves[0]) {
    // Why no launch after it: a chat moved to no lead belongs to nobody's work.
    const lead = moves[0].lead === null ? null : String(moves[0].lead)
    const work = lead && levels > 0 ? found(tx, lead, Number(moves[0].at), 0) : null
    return work && { ...work, via: 'moved' }
  }
  const origin = originOf(tx, earlierOf(tx, chat).at(-1)!)
  if (!origin?.launchedBy || levels === 0 || chain.includes(origin.launchedBy)) {
    return null
  }
  const work = found(tx, origin.launchedBy, origin.at, levels - 1)
  return work && { ...work, via: 'launch' }
}

/** The chat's work: a record on it, on its handoff chain, on its lead; else it is its own work. */
export function resolveWork(tx: OgeTx, chat: string): FoundWork {
  return (
    found(tx, chat, null, LAUNCH_LEVELS) ?? {
      work: `chat:${earlierOf(tx, chat).at(-1)!}`,
      via: 'own'
    }
  )
}
