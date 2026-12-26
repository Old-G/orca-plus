// Custom build (P6): the owner's Done on tasks of the Progress screen, and taking it back. Both only add
// rows. Undo = DROP TABLE work_stage_returns: every Done taken back counts again.
import {
  HQ_PROGRESS_KEEPS_SINCE,
  hqWorkPlanRowShown,
  type HqWorkDonePress,
  type HqWorkDoneResult,
  type HqWorkReturnResult
} from '../../../shared/hq-work-done'
import type { PulseWorkCard, PulseWorkTask } from '../../../shared/hq-work-plan'
import type { PulseCore } from './pulse-core'
import { priorWork } from './pulse-headquarters-address'
import { text } from './pulse-row-fields'
import { addWorkStage, workStageStates } from './pulse-work-stages'
import { parseCard, type WorkTaskSources } from './pulse-work-tasks'

const taskKey = (work: string, task: string): string => `${work}\u0000${task}`
// Why the first word: a plan may write «T1 (DEV-1)» where the record says «T1».
const word = (id: string): string => id.split(/\s/)[0]

/** The task's row in its plan now, matched as the screen matches it: by the whole id, else by a word only one has. */
function planRowNow(core: PulseCore): (work: string, task: string) => PulseWorkTask | undefined {
  const plans = new Map<string, Map<string, PulseWorkTask>>()
  const read = core.db.prepare('SELECT card FROM works WHERE key = ?')
  return (work, task) => {
    let rows = plans.get(work)
    if (!rows) {
      const card = read.get(work)
      rows = new Map((card ? parseCard(card).tasks : []).map((row) => [row.id, row]))
      plans.set(work, rows)
    }
    const alike = [...rows.values()].filter(({ id }) => word(id) === task)
    return rows.get(task) ?? (alike.length === 1 ? alike[0] : undefined)
  }
}

/** One press, one `at`: that is how the tasks accepted together are found again. */
export function acceptWork(core: PulseCore, tasks: readonly HqWorkDonePress[]): HqWorkDoneResult {
  return core.transaction(() => {
    const at = core.clock.now()
    const last = new Map(
      workStageStates(core).map((state) => [taskKey(state.work, state.task), state.current.id])
    )
    const rowNow = planRowNow(core)
    let accepted = 0
    for (const { work, task, seen, shown } of tasks) {
      const row = shown === null ? undefined : rowNow(work, task)
      // Why the row too: a plan reopens or rewrites it without a stage record.
      const sameRow = shown === null || (row !== undefined && hqWorkPlanRowShown(row) === shown)
      if ((last.get(taskKey(work, task)) ?? null) !== seen || !sameRow) {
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

/**
 * Marks the rows Progress must hold until Done: once open in a going plan, or taken since the boundary.
 * One the plan and its archive lost stays as it was last seen. Only within the same lasting work: a new
 * plan under an old name owes nothing.
 */
export function keepWorkTasks(
  core: PulseCore,
  card: PulseWorkCard,
  fileId: string | null,
  keys: ReadonlySet<string>,
  { lockedAt }: WorkTaskSources
): PulseWorkCard {
  const work = priorWork(core, card.key, fileId, keys)
  const stored = work
    ? core.db.prepare('SELECT card FROM works WHERE key = ?').get(text(work, 'plan_key'))
    : undefined
  const before = stored ? parseCard(stored).tasks : []
  const held = before.filter((task) => task.kept)
  const ids = new Set(card.tasks.map(({ id }) => id))
  const idsBefore = new Set(before.map(({ id }) => id))
  const gone = held.filter(({ id }) => !ids.has(id))
  const fresh = [...ids].filter((id) => !idsBefore.has(id))
  // «T1» written as «T1 (DEV-1)» is the same row only when no other one could be meant.
  const renamed = new Map(
    gone.flatMap(({ id }) => {
      const to = fresh.filter((one) => word(one) === word(id))
      const from = gone.filter((one) => word(one.id) === word(id))
      return to.length === 1 && from.length === 1 ? [[id, to[0]] as const] : []
    })
  )
  const heldNow = new Set([...held.map(({ id }) => id), ...renamed.values()])
  const stays = (task: PulseWorkTask): boolean =>
    heldNow.has(task.id) ||
    (!task.done && card.state !== 'done') ||
    [task.id, word(task.id)].some(
      (row) => (lockedAt.get(taskKey(card.key, row)) ?? 0) >= HQ_PROGRESS_KEEPS_SINCE
    )
  return {
    ...card,
    tasks: [
      ...card.tasks.map((task) => (stays(task) ? { ...task, kept: true as const } : task)),
      ...gone.filter(({ id }) => !renamed.has(id))
    ]
  }
}
