// Custom build (P2f): which plan a name in HQ/runs means. A plan is its file: when the file is renamed,
// its lasting id (hq_work), its card and the chats on its rows go along, and the old name is free.
import type { PulseCore } from './pulse-core'
import { optionalText, text } from './pulse-row-fields'

type NamedFile = { key: string; path: string; fileId?: string | null }
/** `path`: where its file was last read; empty once another plan's file is there. */
type KnownPlan = { id: string; key: string; fileId: string | null; path: string | null }

/** The name of a plan whose own name another plan took, until its file is seen again. */
const namelessKey = (workId: string): string => `replaced:${workId}`

/** Only a file identity that one file and one plan have; never a similar title or agent. */
function uniqueByFile<T extends { fileId?: string | null }>(all: readonly T[]): Map<string, T> {
  const found = new Map<string, T | null>()
  for (const one of all) {
    if (one.fileId) {
      found.set(one.fileId, found.has(one.fileId) ? null : one)
    }
  }
  return new Map([...found].flatMap(([id, one]) => (one ? [[id, one] as const] : [])))
}

/** When the file was made: the last part of its id (see hqPlanFileId). */
const bornAt = (fileId: string): number => Math.floor(Number(fileId.split(':').at(-1)))

function rename(core: PulseCore, plan: KnownPlan, from: string, to: string, before: number): void {
  const { db } = core
  db.prepare('UPDATE hq_work SET plan_key = ?, revision = revision + 1 WHERE work_id = ?').run(
    to,
    plan.id
  )
  // Why a copy, marked gone: the old name keeps its row for its page; a plan read now is live again.
  db.prepare(
    `INSERT OR REPLACE INTO works (key, title, plan_path, goal_text, goal_source, state, state_why, card, created_at, updated_at, gone_at)
    SELECT ?, title, plan_path, goal_text, goal_source, state, state_why, json_set(card, '$.key', ?), created_at, updated_at, COALESCE(gone_at, ?) FROM works WHERE key = ?`
  ).run(to, to, core.clock.now(), from)
  // Why the later one wins: a chat may have taken a row under the new name before the plan was read.
  db.prepare(
    `INSERT INTO task_locks (plan, row, session_id, at)
    SELECT ?, row, session_id, at FROM task_locks WHERE plan = ? AND at < ?
    ON CONFLICT(plan, row) DO UPDATE SET session_id = excluded.session_id, at = excluded.at WHERE excluded.at > task_locks.at`
  ).run(to, from, before)
  db.prepare('DELETE FROM task_locks WHERE plan = ? AND at < ?').run(from, before)
}

/**
 * Gives each name to the plan whose file has it now, for all files at once and before anything is read or
 * written by name, so the order of the files decides nothing. A name keeps its plan when the file is new
 * to us and the old one is nowhere: an editor saves by replacing the file.
 * `elsewhere`: names whose known plan is still on disk in another HQ folder.
 */
export function claimPlanNames(
  core: PulseCore,
  files: readonly NamedFile[],
  elsewhere: ReadonlySet<string>
): void {
  const known = core.db
    .prepare(
      'SELECT h.work_id, h.plan_key, h.file_id, w.plan_path FROM hq_work h LEFT JOIN works w ON w.key = h.plan_key'
    )
    .all()
    .map((row): KnownPlan => ({
      id: text(row, 'work_id'),
      key: text(row, 'plan_key'),
      fileId: optionalText(row, 'file_id'),
      path: optionalText(row, 'plan_path')
    }))
  const byKey = new Map(known.map((plan) => [plan.key, plan]))
  const planOfFile = uniqueByFile(known)
  const ownerOf = new Map<string, KnownPlan>()
  for (const [fileId, { key }] of uniqueByFile(files)) {
    const plan = planOfFile.get(fileId)
    if (plan) {
      ownerOf.set(key, plan)
    }
  }
  const found = new Set(ownerOf.values())
  // A plan of an HQ folder that is on again, its file saved by replacing it while the folder was off.
  for (const { key, path } of files) {
    const parked = known.filter((plan) => plan.path === path && plan.key === namelessKey(plan.id))
    if (
      !ownerOf.has(key) &&
      byKey.get(key)?.path !== path &&
      parked.length === 1 &&
      !found.has(parked[0])
    ) {
      ownerOf.set(key, parked[0])
      found.add(parked[0])
    }
  }
  // The names a file new to us took from a known plan: chats on its rows since it was made are its own.
  const bornUnder = new Map<string, number>()
  const leaving = new Set<KnownPlan>()
  for (const { key, fileId } of files) {
    const named = byKey.get(key)
    if (!named || ownerOf.get(key) === named) {
      continue
    }
    if (!ownerOf.has(key) && !found.has(named) && !elsewhere.has(key)) {
      ownerOf.set(key, named)
      continue
    }
    leaving.add(named)
    if (!ownerOf.has(key) && fileId && !elsewhere.has(key)) {
      bornUnder.set(key, bornAt(fileId))
    }
  }
  const moved = [...ownerOf].filter(([key, plan]) => plan.key !== key)
  for (const [, plan] of moved) {
    leaving.add(plan)
  }
  // Why: only a plan whose own path is free may come back by it.
  const owners = new Set(ownerOf.values())
  const paths = new Set(files.map((file) => file.path))
  const pathLost = known.filter((plan) => plan.path && paths.has(plan.path) && !owners.has(plan))
  if (leaving.size === 0 && pathLost.length === 0) {
    return
  }
  core.transaction(() => {
    // Why through no name at all: names are unique, and two plans may swap theirs.
    for (const plan of leaving) {
      const nameless = namelessKey(plan.id)
      if (plan.key !== nameless) {
        rename(core, plan, plan.key, nameless, bornUnder.get(plan.key) ?? Number.MAX_SAFE_INTEGER)
      }
    }
    const lostPath = core.db.prepare("UPDATE works SET plan_path = '' WHERE key = ?")
    for (const plan of pathLost) {
      lostPath.run(namelessKey(plan.id))
    }
    const forget = core.db.prepare('DELETE FROM works WHERE key = ?')
    for (const [key, plan] of moved) {
      rename(core, plan, namelessKey(plan.id), key, Number.MAX_SAFE_INTEGER)
      forget.run(namelessKey(plan.id))
    }
  })
}
