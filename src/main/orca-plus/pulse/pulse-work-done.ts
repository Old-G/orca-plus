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

/** One press, one `at`: that is how the tasks accepted together are found again. */
export function acceptWork(core: PulseCore, tasks: readonly HqWorkDonePress[]): HqWorkDoneResult {
  return core.transaction(() => {
    const at = core.clock.now()
    const last = new Map(
      workStageStates(core).map((state) => [taskKey(state.work, state.task), state.current.id])
    )
    let accepted = 0
    for (const { work, task, seen } of tasks) {
      if ((last.get(taskKey(work, task)) ?? null) !== seen) {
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

/** A renamed plan has no card under its new name yet, and must not lose its rows by it. */
function cardBeforeRename(
  core: PulseCore,
  fileId: string | null | undefined
): SqliteRow | undefined {
  return fileId
    ? core.db
        .prepare(
          'SELECT w.card FROM hq_work h JOIN works w ON w.key = h.plan_key WHERE h.file_id = ?'
        )
        .get(fileId)
    : undefined
}

/** Marks the rows Progress must hold until Done: once open in a going plan, or taken since the boundary. */
export function keepWorkTasks(
  core: PulseCore,
  card: PulseWorkCard,
  stored: SqliteRow | undefined,
  fileId: string | null | undefined,
  { lockedAt }: WorkTaskSources
): PulseWorkCard {
  const before = stored ?? cardBeforeRename(core, fileId)
  const word = (id: string): string => id.split(/\s/)[0]
  const kept = new Set(
    (before ? parseCard(before).tasks : []).filter((task) => task.kept).map((task) => word(task.id))
  )
  const stays = (task: PulseWorkTask): boolean =>
    kept.has(word(task.id)) ||
    (!task.done && card.state !== 'done') ||
    [task.id, word(task.id)].some(
      (row) => (lockedAt.get(taskKey(card.key, row)) ?? 0) >= HQ_PROGRESS_KEEPS_SINCE
    )
  return {
    ...card,
    tasks: card.tasks.map((task) => (stays(task) ? { ...task, kept: true as const } : task))
  }
}
