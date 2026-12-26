// Custom build: what `orca hq task-event` writes — a «Ход» line of the row file (hq-task-progress, C7)
// and the stage of a task (hq-work-stages, P2).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseHqWorkPlan } from '../../shared/hq-work-plan'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqPlanFileId } from '../orca-plus/pulse/pulse-works-files'
import { createHqTaskProgress, provideHqTaskProgress } from './hq-task-progress'
import { createHqWorkStageRecorder, provideHqWorkStages } from './hq-work-stage-record'

/** Reads the plans now when the file under this name is not the one Orca+ knows by it. */
export function hqPlanMeeter(
  store: Store,
  runtime: OrcaRuntimeService
): (plan: string) => Promise<void> {
  return async (plan) => {
    const hq = store.getSettings().hqPath
    if (!hq) {
      return
    }
    const path = join(hq, 'runs', `${plan}.md`)
    if (runtime.pulseWorkStages().knowsPlan(plan, await hqPlanFileId(path))) {
      return
    }
    // Why: reading every plan takes seconds, and a file that is no Lead plan never gets an id by it.
    const text = await readFile(path, 'utf8')
    if (parseHqWorkPlan(plan, text)) {
      await runtime.pulseSyncPlans(join(hq, 'runs'))
    }
  }
}

export function registerHqTaskEvents(
  store: Store,
  runtime: OrcaRuntimeService,
  liveSessionOf: (sessionId: string) => string
): void {
  const shared = {
    enabled: () => store.getSettings().hqTaskProgressEnabled !== false,
    hqPath: () => store.getSettings().hqPath ?? null,
    rowsOf: (ids: readonly string[]) => runtime.pulseChats().taskRowsOf(ids),
    liveSessionOf,
    now: Date.now
  }
  provideHqTaskProgress(createHqTaskProgress(shared))
  provideHqWorkStages(
    createHqWorkStageRecorder({
      ...shared,
      isLocked: (key) => runtime.pulseChats().taskLockOf(key) !== null,
      chainOf: (sessionId) => runtime.pulseWorkStages().chainOf(sessionId),
      roleOf: (sessionId) => runtime.pulseChats().roleOf(sessionId),
      leadsOpenPlan: (sessionId) => runtime.pulseWorkStages().leadsOpenPlan(sessionId),
      startedByChat: (sessionId) => runtime.pulseWorkStages().startedByChat(sessionId),
      meetPlan: hqPlanMeeter(store, runtime),
      planIdOf: (plan) => runtime.pulseWorkStages().planIdOf(plan),
      append: (entry) => runtime.pulseWorkStages().append(entry)
    })
  )
}
