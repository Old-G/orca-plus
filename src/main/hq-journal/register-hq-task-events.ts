// Custom build: what `orca hq task-event` writes — a «Ход» line of the row file (hq-task-progress, C7)
// and the stage of a task (hq-work-stages, P2).
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createHqTaskProgress, provideHqTaskProgress } from './hq-task-progress'
import { createHqWorkStageRecorder, provideHqWorkStages } from './hq-work-stage-record'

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
      currentName: (plan) => runtime.pulseWorkStages().currentName(plan),
      append: (entry) => runtime.pulseWorkStages().append(entry)
    })
  )
}
