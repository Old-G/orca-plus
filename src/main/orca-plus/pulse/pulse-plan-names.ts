// Custom build (hq-work-stages, S29): which plan a name in HQ/runs means. A name can be given to another
// plan; the plan's lasting id (hq_work) and the row locks taken under the old name must not go with it.
import type { PulseCore } from './pulse-core'
import { optionalText, text } from './pulse-row-fields'

/** A plan whose name another plan took: it has no name until its own file is seen again. */
const NAMELESS = 'replaced:'
export const isNamelessPlan = (key: string): boolean => key.startsWith(NAMELESS)

/**
 * Gives each plan name to the plan whose file has it now, before anything is read or written by name.
 * A plan is its file: only a unique file identity moves it, never a similar title or agent. A name keeps
 * its plan when the file is new to us and the old one is nowhere (an editor saves by replacing the file).
 * `elsewhere`: names whose known plan is still on disk in another HQ folder.
 */
export function claimPlanNames(
  core: PulseCore,
  files: readonly { key: string; fileId?: string | null }[],
  elsewhere: ReadonlySet<string>
): void {
  const known = core.db
    .prepare('SELECT work_id, plan_key, file_id FROM hq_work')
    .all()
    .map((row) => ({
      id: text(row, 'work_id'),
      key: text(row, 'plan_key'),
      fileId: optionalText(row, 'file_id')
    }))
  const byKey = new Map(known.map((plan) => [plan.key, plan]))
  const ownerOf = new Map<string, (typeof known)[number]>()
  for (const { key, fileId } of files) {
    const same = fileId ? known.filter((plan) => plan.fileId === fileId) : []
    if (same.length === 1) {
      ownerOf.set(key, same[0])
    }
  }
  const found = new Set([...ownerOf.values()].map((plan) => plan.id))
  for (const { key } of files) {
    const named = byKey.get(key)
    if (!ownerOf.has(key) && named && !found.has(named.id) && !elsewhere.has(key)) {
      ownerOf.set(key, named)
    }
  }
  const lost = files.flatMap(({ key }) => {
    const named = byKey.get(key)
    return named && ownerOf.get(key)?.id !== named.id ? [named] : []
  })
  const moved = [...ownerOf].filter(([key, plan]) => plan.key !== key)
  if (lost.length === 0 && moved.length === 0) {
    return
  }
  core.transaction(() => {
    const rename = core.db.prepare(
      'UPDATE hq_work SET plan_key = ?, revision = revision + 1 WHERE work_id = ?'
    )
    const left = core.db.prepare(
      'INSERT INTO hq_plan_names (plan_key, work_id, left_at) VALUES (?, ?, ?)'
    )
    for (const plan of new Set([...lost, ...moved.map(([, plan]) => plan)])) {
      if (!isNamelessPlan(plan.key)) {
        left.run(plan.key, plan.id, core.clock.now())
      }
    }
    // Why first: a name is unique, so it is freed before the next plan gets it.
    for (const plan of lost) {
      rename.run(`${NAMELESS}${plan.id}`, plan.id)
    }
    for (const [key, plan] of moved) {
      rename.run(key, plan.id)
    }
  })
}

/** Whether the plan that has this name now is the one that had it at `at`. */
export function samePlanSince(core: PulseCore): (key: string, at: number) => boolean {
  const left = core.db
    .prepare('SELECT plan_key, work_id, left_at FROM hq_plan_names ORDER BY left_at, rowid')
    .all()
  const now = new Map(
    core.db
      .prepare('SELECT plan_key, work_id FROM hq_work')
      .all()
      .map((row) => [text(row, 'plan_key'), text(row, 'work_id')])
  )
  return (key, at) => {
    const then = left.find((row) => row.plan_key === key && Number(row.left_at) >= at)
    return !then || then.work_id === now.get(key)
  }
}
