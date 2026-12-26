// Custom build (hq-work-stages, P2): `orca hq task-event stage` — which task the caller means, whether
// its report is there, and one appended record. «Ты принял» never comes through here.
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { HqChatRole } from '../../shared/hq-chat-role'
import { hqPlanTasks } from '../../shared/hq-plan-tasks'
import {
  HQ_TASK_LOCK_NONE,
  hqTaskLabel,
  parseHqTaskFlag,
  type HqTaskKey
} from '../../shared/hq-task-lock'
import {
  readHqWorkStageInput,
  type HqWorkStageInput,
  type HqWorkStageResult,
  type HqWorkStageTask
} from '../../shared/hq-work-stage'
import { readHqWikiPage } from '../hq-project-pages/hq-wiki-files'
import type { WorkStageAppended, WorkStageEntry } from '../orca-plus/pulse/pulse-work-stages'
import { CLOSED_ROWS_FILES } from '../orca-plus/pulse/pulse-works-files'
import { HQ_SAFE_PLAN, HQ_SAFE_ROW } from './hq-task-progress'

export type HqWorkStageDeps = {
  enabled: () => boolean
  hqPath: () => string | null
  /** The plan rows held by these chats, oldest first. */
  rowsOf: (sessionIds: readonly string[]) => HqTaskKey[]
  isLocked: (key: HqTaskKey) => boolean
  /** The chat and the chats it continued, back to the first. */
  chainOf: (sessionId: string) => string[]
  liveSessionOf: (sessionId: string) => string
  roleOf: (sessionId: string) => HqChatRole | null
  leadsOpenPlan: (sessionId: string) => boolean
  /** Another chat started this one (a launch, not a handoff). */
  startedByChat: (sessionId: string) => boolean
  /** Reads the plans now when Orca+ has not met this file under this name yet: the record gets the plan's
   *  lasting id, and a renamed plan takes the chats on its rows along. */
  meetPlan: (plan: string) => Promise<void>
  /** The plan's lasting id; null when it has none. */
  planIdOf: (plan: string) => string | null
  append: (entry: WorkStageEntry) => WorkStageAppended
  now: () => number
}

export type HqWorkStageRecorder = {
  record: (
    ask: HqWorkStageInput & { callerSessionId: string; task?: string }
  ) => Promise<HqWorkStageResult>
}

/** The row as Progress finds it: by its id, or by the first word when only one row has it («T1 (DEV-1)»). */
function planHasRow(plan: string, closed: readonly string[], row: string): boolean {
  const ids = hqPlanTasks(plan, closed).map(({ id }) => id)
  return ids.includes(row) || ids.filter((id) => id.split(/\s/)[0] === row).length === 1
}

/** `planId`: which plan the row was found in. */
type Target = { task: HqWorkStageTask; planId: string | null }

const NAME_THE_ROW = '--task <plan>:<row>, e.g. --task 2026-11-28-refunds:T3'

export function createHqWorkStageRecorder(deps: HqWorkStageDeps): HqWorkStageRecorder {
  const readRun = async (...path: string[]): Promise<string | null> => {
    const hq = deps.hqPath()
    return hq ? readFile(join(hq, 'runs', ...path), 'utf8').catch(() => null) : null
  }

  const namedTask = async (flag: string): Promise<Target> => {
    const key = parseHqTaskFlag(flag)
    if (!key || !HQ_SAFE_PLAN.test(key.plan)) {
      throw new Error(`Not written: name the plan row: ${NAME_THE_ROW}.`)
    }
    if (!deps.hqPath()) {
      throw new Error('Not written: no HQ folder is set (Settings → Workspace → HQ).')
    }
    const noPlan = `Not written: there is no plan ${key.plan} in HQ/runs.`
    if ((await readRun(`${key.plan}.md`)) === null) {
      throw new Error(noPlan)
    }
    await deps.meetPlan(key.plan)
    const planId = deps.planIdOf(key.plan)
    const plan = await readRun(`${key.plan}.md`)
    if (plan === null) {
      throw new Error(noPlan)
    }
    const closed = await Promise.all(
      CLOSED_ROWS_FILES.map(async (file) => (await readRun(key.plan, file)) ?? '')
    )
    // Why the row file and the lock count too: a closed row may be in no table any more.
    const known =
      planHasRow(plan, closed, key.row) ||
      deps.isLocked(key) ||
      (await readRun(key.plan, `${key.row}.md`)) !== null
    if (!known) {
      throw new Error(`Not written: there is no row ${hqTaskLabel(key)}.`)
    }
    return { task: { work: key.plan, task: key.row }, planId }
  }

  const ownTask = async (sessionId: string, noRow: boolean): Promise<Target> => {
    const chain = deps.chainOf(sessionId)
    // Why the live end too: a chat that handed its row on may still report the turn it is finishing.
    // `none` is the chat's own word that this work is on no plan: the row it holds is not looked at.
    const heldNow = (): HqTaskKey | undefined =>
      noRow
        ? undefined
        : deps.rowsOf([...new Set([...chain, deps.liveSessionOf(sessionId)])]).at(-1)
    let held = heldNow()
    if (held && HQ_SAFE_PLAN.test(held.plan) && (await readRun(`${held.plan}.md`)) !== null) {
      await deps.meetPlan(held.plan)
      held = heldNow()
    }
    if (held) {
      if (!HQ_SAFE_PLAN.test(held.plan) || !HQ_SAFE_ROW.test(held.row)) {
        throw new Error('Not written: the row this chat holds has an unsafe name.')
      }
      const work = held.plan
      const planId = deps.planIdOf(work)
      // Why: the row's lock keeps the name the plan had; under it a renamed plan would get a second history.
      if ((await readRun(`${work}.md`)) === null) {
        throw new Error(
          `Not written: the plan ${work} of this chat's row is not in HQ/runs; if it was renamed, name the row: ${NAME_THE_ROW}.`
        )
      }
      return { task: { work, task: held.row }, planId }
    }
    const role = deps.roleOf(sessionId)
    if (
      role === 'lead' ||
      role === 'sublead' ||
      role === 'review' ||
      deps.leadsOpenPlan(sessionId)
    ) {
      throw new Error(
        `Not written: this chat works on a plan but holds no row, so say which task it is: ${NAME_THE_ROW}.`
      )
    }
    const first = chain.at(-1) ?? sessionId
    if ((role === 'worker' || deps.startedByChat(first)) && !noRow) {
      throw new Error(
        `Not written: another chat started this one and it holds no plan row, so say which task it is: ${NAME_THE_ROW}; if it is not on any plan: --task none.`
      )
    }
    return { task: { work: `chat:${first}`, task: '' }, planId: null }
  }

  const checkedReport = async (report: string | null): Promise<string | null> => {
    if (report === null || /^https:\/\/\S+$/i.test(report)) {
      return report
    }
    const hq = deps.hqPath()
    const inside = hq && isAbsolute(report) ? relative(hq, report) : report
    const path = inside.split(sep).join('/')
    if (!hq || !(await readHqWikiPage(hq, path).catch(() => null))) {
      throw new Error(
        `Not written: --report takes an existing .md page inside HQ (path from its root) or an https link, got "${report}".`
      )
    }
    return path
  }

  return {
    record: async ({ callerSessionId, task, ...input }) => {
      const read = readHqWorkStageInput(input)
      if (!deps.enabled()) {
        throw new Error('Not written: plan row progress is off (setting hqTaskProgressEnabled).')
      }
      const noRow = task?.trim().toLowerCase() === HQ_TASK_LOCK_NONE
      const { task: target, planId } =
        task === undefined || noRow ? await ownTask(callerSessionId, noRow) : await namedTask(task)
      // Why after the task: the plan is the one named when the chat said it, however long the page takes.
      const report = await checkedReport(read.report)
      if (target.task) {
        // Why again: the row was checked in files, and its plan's name may have gone to another one since.
        await deps.meetPlan(target.work)
        if (deps.planIdOf(target.work) !== planId) {
          throw new Error(
            `Not written: ${target.work} is another plan now; say the stage again: ${NAME_THE_ROW}.`
          )
        }
      }
      const appended = deps.append({
        ...target,
        ...read,
        report,
        by: 'agent',
        sessionId: callerSessionId,
        at: deps.now()
      })
      return { event: 'stage', ok: true, ...appended }
    }
  }
}

let provided: HqWorkStageRecorder | null = null

export function provideHqWorkStages(recorder: HqWorkStageRecorder | null): void {
  provided = recorder
}

export function getHqWorkStages(): HqWorkStageRecorder | null {
  return provided
}
