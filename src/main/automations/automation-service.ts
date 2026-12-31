import { automationRunPlaces, type AutomationRunPlace } from './dispatch/automation-run-place'
import { AutomationDispatchCancelledError } from './dispatch/automation-dispatch-cancelled-error'
import type { Store } from '../persistence/loading-store/store'
import {
  isFinalAutomationRunStatus,
  type AutomationDispatchResult,
  type AutomationRun,
  type AutomationRunStarter
} from '../../shared/automations/history/automation-run'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  captureLegacyRunTarget,
  resolveAutomationRunTarget,
  type AutomationRunTargetResult
} from './ownership/run-target-resolution'
import { writeAutomationRunUsage } from './run-history/run-usage-collection'
import type * as Launch from './launch/automation-launch'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { createCoalescingKeyedRunner } from '../../shared/concurrency/coalescing-keyed-runner'
import { clearAutomationDispatchTokens } from './ownership/dispatch-tokens'
import { AutomationRunCompletionWatcher } from './observation/run-completion-watcher'
import {
  holdRestartCatchUp,
  settleRestartCatchUp,
  type RestartCatchUp
} from './dispatch/automation-restart-catch-up'
import { createAutomationRunWriter, type CancellableRunWriter } from './run-history/run-writer'
import { reportAutomationScheduleDrift } from './dispatch/schedule-drift-report'
import {
  canDispatchTo,
  describeAdmissionRefusal,
  recordRefusedAutomationRun
} from './dispatch/dispatch-refusal'
import type { RunTerminalRetention } from './terminal-retention/run-terminal-retention'
import { AutomationWakeGate } from './dispatch/automation-wake-settle'
import { ClaudeSignInCatchUp } from './dispatch/claude-sign-in-catch-up'
import { owesClaudeBackgroundCatchUp } from './dispatch/claude-background-pause-skip'
import {
  claudeBackgroundAdmits,
  claudeBackgroundNote
} from '../claude-limit-guard/claude-background-gate'
import type { AutomationsChangedPayload } from '../../shared/remote-runtime/session-graph/runtime-client-events'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import { errorMessage } from '../../shared/errors/error-message'
import {
  runForEvent,
  type AutomationOnceEffects,
  type AutomationTriggerRunContext,
  type EventRunOptions
} from './automation-trigger-runs'
import { manualRunOccurrence } from './automation-rerun'
import { runDueAutomations } from './automation-due-runs'
import type { AutomationServiceOptions } from './automation-service-options'

const DEFAULT_TICK_MS = 60 * 1000

export class AutomationService {
  private readonly tickMs: number
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly duePasses = createCoalescingKeyedRunner<void>()
  private stopped = false
  private runsAwaitingWindow: {
    reconciled: readonly AutomationRun[]
    manual: (() => void)[]
  } | null = null
  private dispatchGeneration = 0
  private readonly allowRemoteHostScheduling: boolean
  /** Settled by the first admitted pass: held rows rerun within Grace, stranded owners hear of it. */
  private restartCatchUp: RestartCatchUp | null = null
  private readonly automationLanes = new Map<string, Promise<void>>()
  private readonly precheckingRuns = new Map<string, { runId: string; abort: AbortController }>()
  private readonly precheckRemovals = new Map<string, Promise<void>>()
  /** Shares this service's lanes and tick; `drain` closes unused completed run terminals. */
  readonly runTerminalRetention: RunTerminalRetention | null
  /** A bot's waits: their cards in its Chat, their expiry and removal. */
  once: AutomationOnceEffects | null = null
  /** Other schedules on this tick, such as bots' Look around; called while the scheduler runs. */
  onTick: (() => void) | null = null
  private readonly runs: CancellableRunWriter
  private readonly signInCatchUp: ClaudeSignInCatchUp
  private readonly completionWatcher: AutomationRunCompletionWatcher | null
  /** Desktop automation traffic holds this lease to defer queued external probes. */
  externalProbePriority: (<T>(run: () => T) => T) | null = null
  readonly wakeGate = new AutomationWakeGate()

  constructor(
    private readonly store: Store,
    private readonly opts: AutomationServiceOptions = {}
  ) {
    this.tickMs = opts.tickMs ?? DEFAULT_TICK_MS
    this.allowRemoteHostScheduling = opts.allowRemoteHostScheduling ?? false
    this.runs = createAutomationRunWriter(store, opts.onAutomationsChanged ?? null)
    this.completionWatcher = opts.terminalObserver
      ? new AutomationRunCompletionWatcher({
          observer: opts.terminalObserver,
          getRunsSnapshot: () => store.getAutomationRunsSnapshot(),
          pendingQuitResume: opts.pendingQuitResume,
          markDispatchResult: (result, onAccepted) => this.markDispatchResult(result, onAccepted),
          isHostQuitting: opts.isHostQuitting
        })
      : null
    this.signInCatchUp = new ClaudeSignInCatchUp(opts.releaseSignInPane)
    this.runTerminalRetention = opts.runTerminalRetention?.(this) ?? null
  }

  publishAutomationsChanged(payload: AutomationsChangedPayload = {}): void {
    this.opts.onAutomationsChanged?.(payload)
  }

  start(options?: { waitForWindow?: boolean }): void {
    if (this.timer) {
      return
    }
    this.stopped = false
    this.timer = setInterval(() => {
      if (this.runsAwaitingWindow) {
        this.onWindowGraphReady()
        return
      }
      this.onTick?.()
      void this.evaluateDueRuns()
      void this.runTerminalRetention?.sweep()
    }, this.tickMs)
    // Bot runs can start before the window reconnects. Only recover runs present at startup.
    const { reconciled, catchUp } = holdRestartCatchUp(this.store, Boolean(this.completionWatcher))
    this.restartCatchUp = catchUp
    if (options?.waitForWindow) {
      this.runsAwaitingWindow = { reconciled, manual: [] }
    } else {
      this.reconcileStartupRuns(reconciled)
    }
  }

  private reconcileStartupRuns(reconciled: readonly AutomationRun[]): void {
    // Settles unclaimed pending rows before catch-up could claim one again.
    this.completionWatcher?.reconcileRetainedRuns(reconciled)
    reportAutomationScheduleDrift(this.store.listAutomations())
    if (this.availableLauncher()) {
      void this.evaluateDueRuns()
    }
  }

  /** Drain the held startup pass once, even when several windows publish together. */
  onWindowGraphReady(): void {
    if (this.runsAwaitingWindow && !this.stopped && this.availableLauncher()) {
      const { reconciled, manual } = this.runsAwaitingWindow
      this.runsAwaitingWindow = null
      this.reconcileStartupRuns(reconciled)
      for (const launch of manual) {
        launch()
      }
    }
  }

  stop(): void {
    this.stopped = true
    this.runsAwaitingWindow = null
    this.dispatchGeneration += 1
    this.completionWatcher?.dispose()
    clearInterval(this.timer ?? undefined)
    this.timer = null
  }

  /** Empty when a manual run would start nothing on this computer or has no valid target. */
  manualRunPlaces(automationId: string): AutomationRunPlace[] {
    const automation = this.store.listAutomations().find((entry) => entry.id === automationId)
    const target = automation && this.resolveTarget(automation)
    return automation && target?.ok ? automationRunPlaces(this.store, automation, target) : []
  }

  /** With `rerunRunId`, retries that finished run for its own time and event. */
  async runNow(
    automationId: string,
    startedBy?: AutomationRunStarter,
    rerunRunId?: string
  ): Promise<AutomationRun> {
    const generation = this.dispatchGeneration
    const listed = this.store.listAutomations().find((entry) => entry.id === automationId)
    if (!listed) {
      throw new Error('Automation not found.')
    }
    const automation = captureLegacyRunTarget(this.store, listed, this.allowRemoteHostScheduling)
    const target = this.resolveTarget(automation)
    const run = await this.runs.createRun(
      automation,
      ...manualRunOccurrence(this.store, automation, startedBy, rerunRunId)
    )
    // The saved pending row is the acknowledgement; the lane owns execution behind earlier launches.
    const launch = () => this.launchInLane(automation, run, target, generation)
    if (
      this.runsAwaitingWindow &&
      generation === this.dispatchGeneration &&
      target.ok &&
      'repo' in target
    ) {
      this.runsAwaitingWindow.manual.push(launch)
    } else {
      launch()
    }
    return run
  }

  /** Detached so due runs start together; every failure after createRun settles the row. */
  private launchInLane(
    automation: Automation,
    run: AutomationRun,
    target: AutomationRunTargetResult,
    generation: number,
    afterCreate?: () => Promise<unknown>
  ): void {
    void (async () => {
      // A blocked lane must not defer the schedule advance.
      await afterCreate?.()
      await this.requestDispatch(automation, run, target, generation)
    })()
      .catch((error: unknown) => this.recordFailedLaunch(run, generation, error))
      .catch((writeError: unknown) =>
        console.error('[automations] could not record a failed launch', writeError)
      )
  }

  /** Only an unlaunched run of this generation fails; a flush error after launch is not a launch failure. */
  private recordFailedLaunch(run: AutomationRun, generation: number, error: unknown) {
    const current = this.store.listAutomationRuns(run.automationId).find((r) => r.id === run.id)
    if (
      (current?.status === 'pending' || current?.status === 'dispatching') &&
      !this.stopped &&
      generation === this.dispatchGeneration &&
      !(error instanceof AutomationDispatchCancelledError)
    ) {
      return this.markDispatchResult({
        runId: run.id,
        status: 'dispatch_failed',
        error: errorMessage(error)
      })
    }
    return undefined
  }

  /** One run per source event; null when the automation no longer takes it (removed, paused, trigger gone). */
  runForEvent(automationId: string, event: AutomationRunEvent, gate?: EventRunOptions) {
    return runForEvent(this.triggerRunContext(), automationId, event, gate)
  }

  async recordRefusedRun(automationId: string): Promise<void> {
    const automation = this.store.listAutomations().find((entry) => entry.id === automationId)
    if (automation) {
      await recordRefusedAutomationRun({
        store: this.store,
        runs: this.runs,
        automation,
        allowRemoteHostScheduling: this.allowRemoteHostScheduling
      })
    }
  }

  async markDispatchResult(
    result: AutomationDispatchResult,
    onAccepted?: (run: AutomationRun) => void
  ): Promise<AutomationRun> {
    const { run, committed } = await this.runs.commitRun(result, onAccepted)
    if (!committed) {
      return run
    }
    clearAutomationDispatchTokens(run.automationId, run.id)
    if (!isFinalAutomationRunStatus(run.status)) {
      if (run.status === 'dispatched') {
        this.completionWatcher?.watch(run)
      }
      return run
    }
    this.completionWatcher?.forget(run.id)
    // Duplicate completion effects must not recalculate usage with a later attribution window.
    if (run.usage) {
      return run
    }
    return await writeAutomationRunUsage({
      store: this.store,
      runs: this.runs,
      run,
      claudeUsage: this.opts.claudeUsage ?? null,
      codexUsage: this.opts.codexUsage ?? null
    })
  }

  readonly moveRunChat: CancellableRunWriter['moveChat'] = (...args) => this.runs.moveChat(...args)

  /** A tick during a pass queues one more pass at that tick's time; later ticks replace it, so a pass spanning two or more ticks catches up only the newest one. */
  private evaluateDueRuns(): Promise<void> {
    const now = Date.now()
    return this.duePasses('due', 'due', async () => {
      // A run started in a dark wake is cut off by the next sleep.
      if (this.stopped || !this.wakeGate.admits(this.store)) {
        return
      }
      const generation = this.dispatchGeneration
      if (this.availableLauncher()) {
        this.completionWatcher?.markTerminalSurfaceReady()
      }
      const pass = {
        ctx: this.triggerRunContext(this.wakeGate.takeDelayMs(now, this.tickMs)),
        now,
        isActive: () => !this.stopped && generation === this.dispatchGeneration,
        captureTarget: (listed: Automation) =>
          captureLegacyRunTarget(this.store, listed, this.allowRemoteHostScheduling),
        alert: (automation: Automation) => this.opts.onRunNotLaunched?.(automation),
        // Custom build (claude-background-pause): one run for what the pause skipped.
        onNotDue: async (automation: Automation) => {
          if (
            owesClaudeBackgroundCatchUp(
              automation,
              () => this.store.listAutomationRuns(automation.id),
              now
            )
          ) {
            try {
              await this.catchUpAfterClaudeBackgroundPause(automation, now)
            } catch (error) {
              console.warn('[automations] catch-up after the background pause failed:', error)
            }
          }
        }
      }
      const catchUp = this.restartCatchUp
      this.restartCatchUp = null
      await settleRestartCatchUp(catchUp, pass)
      await runDueAutomations(pass)
      await this.signInCatchUp.run(pass)
    }).catch((error: unknown) => console.error('[automations] scheduler pass failed', error))
  }

  /** Captures the dispatch generation, so a stop() while it waits cancels the launch. */
  private triggerRunContext(wakeGateDelayMs = 0): AutomationTriggerRunContext {
    const generation = this.dispatchGeneration
    return {
      store: this.store,
      runs: this.runs,
      wakeGateDelayMs,
      isActive: () => !this.stopped && generation === this.dispatchGeneration,
      inLane: (automationId, operation) => this.runInAutomationLane(automationId, operation),
      describeRefusal: (target, automation, trigger) => {
        const canDispatch = canDispatchTo(
          { repo: Boolean(this.availableLauncher()), bot: Boolean(this.opts.botDispatcher) },
          target
        )
        return describeAdmissionRefusal(this.store, automation, trigger, { target, canDispatch })
      },
      resolveTarget: this.resolveTarget,
      dispatch: (automation, run, target) =>
        this.requestDispatch(automation, run, target, generation),
      launch: (automation, run, target, afterCreate) =>
        this.launchInLane(automation, run, target, generation, afterCreate),
      once: this.once
    }
  }

  /** Custom build (claude-background-pause): the one run an automation skipped in the pause is owed. */
  private async catchUpAfterClaudeBackgroundPause(listed: Automation, now: number): Promise<void> {
    const generation = this.dispatchGeneration
    const job = `automation «${listed.name}»`
    if (!(await claudeBackgroundAdmits(job))) {
      return
    }
    // Why: the gate may wait for a reading; a run, an edit or a removal in that time decides anew.
    const current = this.store.listAutomations().find((entry) => entry.id === listed.id)
    if (
      this.stopped ||
      generation !== this.dispatchGeneration ||
      !current ||
      !owesClaudeBackgroundCatchUp(current, () => this.store.listAutomationRuns(current.id), now)
    ) {
      return
    }
    const automation = captureLegacyRunTarget(this.store, current, this.allowRemoteHostScheduling)
    const target = this.resolveTarget(automation)
    // Why: an automation that cannot start now stays owed; a refusal row would erase the debt.
    if (
      await describeAdmissionRefusal(this.store, automation, 'scheduled', {
        target,
        canDispatch: canDispatchTo(
          { repo: Boolean(this.availableLauncher()), bot: Boolean(this.opts.botDispatcher) },
          target
        )
      })
    ) {
      return
    }
    claudeBackgroundNote(`catch up ${job}: one run for what the pause skipped`)
    const run = await this.runs.createRun(automation, now)
    this.launchInLane(automation, run, target, generation)
  }

  private readonly resolveTarget = (automation: Automation): AutomationRunTargetResult =>
    resolveAutomationRunTarget(this.store, automation, {
      allowRemoteHostScheduling: this.allowRemoteHostScheduling
    })

  /** The terminal launcher, while a window graph can hold run terminals. */
  private availableLauncher(): Launch.AutomationLauncher | null {
    return this.opts.terminalLauncher?.available() ? this.opts.terminalLauncher.launch : null
  }

  /** Serialize dispatch and retention per automation until launch, without holding the lane during agent work. */
  runInAutomationLane<T>(automationId: string, operation: () => Promise<T>): Promise<T> {
    return runKeyedSerializedOperation(this.automationLanes, automationId, operation)
  }

  /** A delete during a precheck must take effect before that check can start an agent. */
  runAutomationRemoval<T>(
    automationId: string,
    operation: (precheckingRunId?: string) => Promise<T>
  ): Promise<T> {
    const prechecking = this.precheckingRuns.get(automationId)
    if (!prechecking) {
      return this.runInAutomationLane(automationId, operation)
    }
    return runKeyedSerializedOperation(this.precheckRemovals, automationId, async () => {
      try {
        return await operation(prechecking.runId)
      } finally {
        if (!this.store.listAutomations().some((entry) => entry.id === automationId)) {
          prechecking.abort.abort(new Error('The automation was removed during its precheck.'))
        }
      }
    })
  }

  private requestDispatch(
    automation: Automation,
    run: AutomationRun,
    target: AutomationRunTargetResult,
    generation: number
  ): Promise<AutomationRun> {
    return this.runInAutomationLane(automation.id, async () => {
      const { requestAutomationDispatch, runAutomationRequestPrecheck } =
        await import('./dispatch/automation-dispatch-request')
      return requestAutomationDispatch(
        {
          store: this.store,
          runs: this.runs,
          isActive: () => !this.stopped && generation === this.dispatchGeneration,
          launcher: () => this.availableLauncher(),
          botDispatcher: this.opts.botDispatcher ?? null,
          chatDispatcher:
            !this.runsAwaitingWindow && (this.allowRemoteHostScheduling || this.availableLauncher())
              ? (this.opts.chatDispatcher ?? null)
              : null,
          resolveTarget: this.resolveTarget,
          ...(this.opts.onRunRefused ? { onRunRefused: this.opts.onRunRefused } : {}),
          onLaunchTimedOut: () => this.opts.onRunNotLaunched?.(automation),
          runPrecheck: (signal) => {
            const abort = new AbortController()
            this.precheckingRuns.set(automation.id, { runId: run.id, abort })
            return runAutomationRequestPrecheck(
              this.store,
              automation.id,
              run.id,
              this.resolveTarget,
              AbortSignal.any([signal, abort.signal]),
              this.opts.botPrecheckHomeOf,
              this.opts.botPrecheckRefusal
            )
          },
          finishPrecheck: async () => {
            this.precheckingRuns.delete(automation.id)
            await this.precheckRemovals.get(automation.id)
          },
          markDispatchResult: (result) => this.markDispatchResult(result),
          watchRun: (dispatched) => this.completionWatcher?.watch(dispatched)
        },
        automation,
        run,
        target
      )
    })
  }
}
