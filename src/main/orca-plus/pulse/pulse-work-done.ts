// Custom build (P6): the owner's Done on tasks of the Progress screen, and taking it back. Both only add
// rows. Undo = DROP TABLE work_stage_returns: every Done taken back counts again.
import {
  HQ_PROGRESS_KEEPS_SINCE,
  type HqWorkDonePress,
  type HqWorkDoneResult,
  type HqWorkReturnResult
} from '../../../shared/hq-work-done'
import type { PulseWorkCard, PulseWorkTask } from '../../../shared/hq-work-plan'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { PulseCore } from './pulse-core'
import { addWorkStage, workStageStates } from './pulse-work-stages'
import { parseCard, type WorkTaskSources } from './pulse-work-tasks'

const taskKey = (work: string, task: string): string => `${work}\u0000${task}`
// Why the first word: a plan may write «T1 (DEV-1)» where the record says «T1».
const word = (id: string): string => id.split(/\s/)[0]

/** Whether the plan has the task open now; false when it knows no such row. */
function openInPlan(core: PulseCore): (work: string, task: string) => boolean {
  const plans = new Map<string, PulseWorkTask[]>()
  const read = core.db.prepare('SELECT card FROM works WHERE key = ?')
  return (work, task) => {
    const row = plans.has(work) ? undefined : read.get(work)
    const rows = plans.get(work) ?? (row ? parseCard(row).tasks : [])
    plans.set(work, rows)
    const found = rows.find(({ id }) => id === task) ?? rows.find(({ id }) => word(id) === task)
    return found ? !found.done : false
  }
}

/** One press, one `at`: that is how the tasks accepted together are found again. */
export function acceptWork(core: PulseCore, tasks: readonly HqWorkDonePress[]): HqWorkDoneResult {
  return core.transaction(() => {
    const at = core.clock.now()
    const last = new Map(
      workStageStates(core).map((state) => [taskKey(state.work, state.task), state.current.id])
    )
    const isOpen = openInPlan(core)
    let accepted = 0
    for (const { work, task, seen, closed } of tasks) {
      // Why: a row reopened after the screen was read is new work, not what he said Done to.
      if ((last.get(taskKey(work, task)) ?? null) !== seen || (closed && isOpen(work, task))) {
        continue
      }
      const { record } = addWorkStage(core, {
        work,
        task,
        stage: 'accepted',
        by: 'owner',
        sessionId: null,
        at,
        evidence: null,
        partial: null,
        report: null,
        ask: null,
        note: null
      })
      last.set(taskKey(work, task), record.id)
      accepted++
    }
    return { accepted, changed: tasks.length - accepted }
  })
}

export function returnWork(core: PulseCore, acceptedIds: readonly number[]): HqWorkReturnResult {
  return core.transaction(() => {
    const add = core.db.prepare(
      'INSERT OR IGNORE INTO work_stage_returns (accepted_id, at) ' +
        "SELECT id, ? FROM work_stages WHERE id = ? AND stage = 'accepted'"
    )
    const at = core.clock.now()
    return {
      returned: acceptedIds.reduce((sum, id) => sum + Number(add.run(at, id).changes), 0)
    }
  })
}

/** The plan's rows as last written: under the name its file had then, and under the name it has now. */
function tasksBefore(
  core: PulseCore,
  stored: SqliteRow | undefined,
  fileId: string | null | undefined
): PulseWorkTask[] {
  const ofFile = fileId
    ? core.db
        .prepare(
          'SELECT w.card FROM hq_work h JOIN works w ON w.key = h.plan_key WHERE h.file_id = ?'
        )
        .get(fileId)
    : undefined
  const latest = ofFile ? parseCard(ofFile).tasks : []
  const known = new Set(latest.map(({ id }) => word(id)))
  const underName = stored ? parseCard(stored).tasks : []
  return [...latest, ...underName.filter(({ id }) => !known.has(word(id)))]
}

/**
 * Marks the rows Progress must hold until Done: once open in a going plan, or taken since the boundary.
 * One the plan and its archive lost stays as it was last seen.
 */
export function keepWorkTasks(
  core: PulseCore,
  card: PulseWorkCard,
  stored: SqliteRow | undefined,
  fileId: string | null | undefined,
  { lockedAt }: WorkTaskSources
): PulseWorkCard {
  const before = tasksBefore(core, stored, fileId)
  const held = before.filter((task) => task.kept)
  const heldWords = new Set(held.map(({ id }) => word(id)))
  const stays = (task: PulseWorkTask): boolean =>
    heldWords.has(word(task.id)) ||
    (!task.done && card.state !== 'done') ||
    [task.id, word(task.id)].some(
      (row) => (lockedAt.get(taskKey(card.key, row)) ?? 0) >= HQ_PROGRESS_KEEPS_SINCE
    )
  const ids = new Set(card.tasks.map(({ id }) => id))
  const idsBefore = new Set(before.map(({ id }) => id))
  const retitled = new Set([...ids].filter((id) => !idsBefore.has(id)).map(word))
  const lost = held.filter(({ id }) => !ids.has(id) && !retitled.has(word(id)))
  return {
    ...card,
    tasks: [
      ...card.tasks.map((task) => (stays(task) ? { ...task, kept: true as const } : task)),
      ...lost
    ]
  }
}
