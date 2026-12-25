// Custom build (hq-work-stages, P2): `orca hq task-event stage` — which task the caller means, whether
// its report is there, and one appended record. «Ты принял» never comes through here.
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { HqChatRole } from '../../shared/hq-chat-role'
import { hqPlanRows } from '../../shared/hq-plan-rows'
import { hqTaskLabel, parseHqTaskFlag, type HqTaskKey } from '../../shared/hq-task-lock'
import {
  readHqWorkStageInput,
  type HqWorkStageInput,
  type HqWorkStageResult,
  type HqWorkStageTask
} from '../../shared/hq-work-stage'
import { readHqWikiPage } from '../hq-project-pages/hq-wiki-files'
import type { WorkStageAppended, WorkStageEntry } from '../orca-plus/pulse/pulse-work-stages'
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
  append: (entry: WorkStageEntry) => WorkStageAppended
  now: () => number
}

export type HqWorkStageRecorder = {
  record: (
    ask: HqWorkStageInput & { callerSessionId: string; task?: string }
  ) => Promise<HqWorkStageResult>
}

const NAME_THE_ROW = '--task <plan>:<row>, e.g. --task 2026-11-28-refunds:T3'

export function createHqWorkStageRecorder(deps: HqWorkStageDeps): HqWorkStageRecorder {
  const namedTask = async (flag: string): Promise<HqWorkStageTask> => {
    const key = parseHqTaskFlag(flag)
    if (!key || !HQ_SAFE_PLAN.test(key.plan)) {
      throw new Error(`Not written: name the plan row: ${NAME_THE_ROW}.`)
    }
    const hq = deps.hqPath()
    if (!hq) {
      throw new Error('Not written: no HQ folder is set (Settings → Workspace → HQ).')
    }
    const read = (...path: string[]): Promise<string | null> =>
      readFile(join(hq, 'runs', ...path), 'utf8').catch(() => null)
    const plan = await read(`${key.plan}.md`)
    if (plan === null) {
      throw new Error(`Not written: there is no plan ${key.plan} in HQ/runs.`)
    }
    // Why the row file and the lock count too: closed rows leave the plan's table.
    const known =
      hqPlanRows(plan).some((row) => row.id === key.row) ||
      deps.isLocked(key) ||
      (await read(key.plan, `${key.row}.md`)) !== null
    if (!known) {
      throw new Error(`Not written: there is no row ${hqTaskLabel(key)}.`)
    }
    return { work: key.plan, task: key.row }
  }

  const ownTask = (sessionId: string): HqWorkStageTask => {
    const chain = deps.chainOf(sessionId)
    // Why the live end too: a chat that handed its row on may still report the turn it is finishing.
    const held = deps.rowsOf([...new Set([...chain, deps.liveSessionOf(sessionId)])]).at(-1)
    if (held) {
      if (!HQ_SAFE_PLAN.test(held.plan) || !HQ_SAFE_ROW.test(held.row)) {
        throw new Error('Not written: the row this chat holds has an unsafe name.')
      }
      return { work: held.plan, task: held.row }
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
    return { work: `chat:${chain.at(-1) ?? sessionId}`, task: '' }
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
      const target = task === undefined ? ownTask(callerSessionId) : await namedTask(task)
      const report = await checkedReport(read.report)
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
