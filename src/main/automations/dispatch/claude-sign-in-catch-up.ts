// Custom build (sign-in-catch-up): a Claude run turned away at the sign-in before any model was called
// starts once more when the sign-in works again — another account was selected, or the same one signed
// in anew. Any doubt that the run did nothing, or that the limit guard still leads its pane → no start.
import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  AutomationRun,
  AutomationRunSignInRefusal,
  ReadonlyAutomationRun
} from '../../../shared/automations/history/automation-run'
import { runHasEvent } from '../../../shared/automation-event-triggers'
import { WAIT_EXPIRY_MS } from '../../../shared/automation-once'
import {
  claudeBackgroundAdmits,
  claudeBackgroundNote
} from '../../claude-limit-guard/claude-background-gate'
import type { AutomationTriggerRunContext } from '../automation-trigger-runs'
import {
  claudeRunTranscriptSince,
  readClaudeRunModelUse
} from '../observation/claude-sign-in-refusal'
import {
  CLAUDE_BACKGROUND_CATCH_UP_UNLESS_DUE_WITHIN_MS,
  SETTLES_CATCH_UP
} from './claude-background-pause-skip'
import { refusedRunPrecheck } from './claude-sign-in-precheck'
import { claudeSignInFacts, type ClaudeSignInFacts } from './claude-sign-in-facts'

// Why: right after a switch the limit guard types «continue» into the same pane; it goes first.
export const CLAUDE_SIGN_IN_SETTLE_MS = 2 * 60_000

/**
 * What became of the turned-away run's pane. `clear`: nothing goes on there. `wait`: it works, or the
 * guard or the owner leads it. `moved`: it holds another session, so the run's own can't be judged.
 */
export type ReleaseSignInPane = (run: ReadonlyAutomationRun) => Promise<'clear' | 'wait' | 'moved'>

type SignInDebt = ReadonlyAutomationRun & { signInRefusal: Readonly<AutomationRunSignInRefusal> }

/** The later run did this one's work, or takes over what is owed. */
function settlesSignInDebt(run: ReadonlyAutomationRun, debt: ReadonlyAutomationRun): boolean {
  if (
    run.id === debt.id ||
    run.createdAt < debt.createdAt ||
    !SETTLES_CATCH_UP.has(run.status) ||
    // Why: the owner's own try before the sign-in was fixed did nothing, and owes nothing itself.
    (run.trigger === 'manual' && run.signInRefusal && !run.signInRefusal.settled)
  ) {
    return false
  }
  // Why: a rerun keeps the date and event of the run it repeats, so it pays only for that one.
  if (run.rerun) {
    return [run.rerun.sourceRunId, run.rerun.originalRunId].some(
      (id) => id === debt.id || id === debt.rerun?.originalRunId
    )
  }
  // Why: each event is work of its own; scheduled runs of one automation stand for each other.
  return debt.trigger === 'event'
    ? debt.event !== undefined && runHasEvent(run as AutomationRun, debt.event.key)
    : run.trigger !== 'event'
}

/** The automation's runs that are owed one more start once the Claude sign-in works. */
export function openClaudeSignInDebts(
  automation: Automation,
  runs: readonly ReadonlyAutomationRun[],
  now: number
): SignInDebt[] {
  if (!automation.enabled || automation.agentId !== 'claude') {
    return []
  }
  return runs.filter(
    (run): run is SignInDebt =>
      run.signInRefusal !== undefined &&
      !run.signInRefusal.settled &&
      run.status === 'dispatch_failed' &&
      run.trigger !== 'manual' &&
      now - run.createdAt < WAIT_EXPIRY_MS &&
      !runs.some((other) => settlesSignInDebt(other, run))
  )
}

/** Automations whose completed run proves this machine's Claude sign-in. */
export function claudeAutomationIdsSignedInHere(
  automations: readonly Pick<Automation, 'id' | 'agentId' | 'executionTargetType'>[]
): Set<string> {
  return new Set(
    automations
      // Why: an SSH run signs in on its own host.
      .filter((entry) => entry.agentId === 'claude' && entry.executionTargetType !== 'ssh')
      .map((entry) => entry.id)
  )
}

/** Whether the active Claude account is known to work since `refused`. */
export function claudeSignInRestored(
  refused: Pick<AutomationRunSignInRefusal, 'accountId' | 'at'>,
  runs: readonly ReadonlyAutomationRun[],
  claudeAutomationIds: ReadonlySet<string>,
  facts: ClaudeSignInFacts
): boolean {
  const active = facts.activeAccountId()
  const refusals = [refused, ...runs.flatMap((run) => run.signInRefusal ?? [])]
    .filter((refusal) => refusal.accountId === active)
    .map((refusal) => refusal.at)
  if (refusals.length > 0) {
    const last = Math.max(...refusals)
    const signedInAt = active === null ? null : facts.lastAuthenticatedAt(active)
    // Why: a usage reading is no proof here — the old access token answers for hours after the sign-in ended.
    const repaired =
      (signedInAt !== null && signedInAt > last) ||
      runs.some(
        (run) =>
          run.status === 'completed' &&
          claudeAutomationIds.has(run.automationId) &&
          (run.launchedAt ?? 0) > last
      )
    if (!repaired) {
      return false
    }
  }
  return active === refused.accountId || (facts.activeAccountReadAt() ?? 0) > refused.at
}

export type ClaudeSignInCatchUpPass = {
  ctx: AutomationTriggerRunContext
  now: number
  isActive: () => boolean
  captureTarget: (listed: Automation) => Automation
}

export class ClaudeSignInCatchUp {
  /** Run id → the first tick that found the sign-in working. */
  private readonly restoredSince = new Map<string, number>()

  constructor(private readonly releasePane: ReleaseSignInPane = async () => 'clear') {}

  async run(pass: ClaudeSignInCatchUpPass): Promise<void> {
    const facts = claudeSignInFacts()
    if (!facts) {
      return
    }
    const seen = new Set<string>()
    for (const automation of pass.ctx.store.listAutomations()) {
      if (
        !automation.enabled ||
        automation.agentId !== 'claude' ||
        (!automation.once &&
          automation.nextRunAt - pass.now <= CLAUDE_BACKGROUND_CATCH_UP_UNLESS_DUE_WITHIN_MS)
      ) {
        continue
      }
      const runs = pass.ctx.store.listAutomationRuns(automation.id)
      for (const debt of openClaudeSignInDebts(automation, runs, pass.now)) {
        if (!pass.isActive()) {
          return
        }
        seen.add(debt.id)
        try {
          await this.settle(pass, debt, facts)
        } catch (error) {
          console.warn('[automations] catch-up after the Claude sign-in failed:', error)
        }
      }
    }
    for (const id of this.restoredSince.keys()) {
      if (!seen.has(id)) {
        this.restoredSince.delete(id)
      }
    }
  }

  private async settle(
    pass: ClaudeSignInCatchUpPass,
    debt: SignInDebt,
    facts: ClaudeSignInFacts
  ): Promise<void> {
    const { ctx } = pass
    const restored = (at: number): boolean =>
      claudeSignInRestored(
        { accountId: debt.signInRefusal.accountId, at },
        ctx.store.listAutomationRuns(),
        claudeAutomationIdsSignedInHere(ctx.store.listAutomations()),
        facts
      )
    if (!restored(debt.signInRefusal.at)) {
      this.restoredSince.delete(debt.id)
      return
    }
    const since = this.restoredSince.get(debt.id) ?? pass.now
    this.restoredSince.set(debt.id, since)
    if (pass.now - since < CLAUDE_SIGN_IN_SETTLE_MS) {
      return
    }
    /** When the pane was last turned away; null when the run must not start (now, or ever). */
    const untouchedSince = async (): Promise<number | null> => {
      const use = await readClaudeRunModelUse(
        debt.signInRefusal.transcriptPath,
        claudeRunTranscriptSince(debt)
      )
      if (use.kind === 'ran' || use.kind === 'missing') {
        await this.giveUp(ctx, debt)
      }
      return use.kind === 'none' ? use.refusedAt : null
    }
    const seenRefusedAt = await untouchedSince()
    if (seenRefusedAt === null || !restored(seenRefusedAt)) {
      return
    }
    const listed = ctx.store.listAutomations().find((entry) => entry.id === debt.automationId)
    if (!listed || !(await claudeBackgroundAdmits(`automation «${listed.name}»`))) {
      return
    }
    // Why: an automation that cannot start now stays owed; a refusal row would erase the debt.
    const captured = pass.captureTarget(listed)
    const place = ctx.resolveTarget(captured)
    if (await ctx.describeRefusal(place, captured, 'scheduled')) {
      return
    }
    if (place.ok && refusedRunPrecheck(captured, place.cwd, debt) === 'changed') {
      await this.giveUp(ctx, debt)
      return
    }
    if (!pass.isActive()) {
      return
    }
    const pane = await this.releasePane(debt)
    if (pane === 'moved') {
      await this.giveUp(ctx, debt)
    }
    if (pane !== 'clear') {
      return
    }
    const refusedAt = await untouchedSince()
    // Why: every wait above leaves time for a run, an edit, a removal or another switch.
    const current = ctx.store.listAutomations().find((entry) => entry.id === debt.automationId)
    if (
      refusedAt === null ||
      !current ||
      !pass.isActive() ||
      !restored(refusedAt) ||
      !openClaudeSignInDebts(current, ctx.store.listAutomationRuns(current.id), Date.now()).some(
        (run) => run.id === debt.id
      )
    ) {
      return
    }
    const automation = pass.captureTarget(current)
    const target = ctx.resolveTarget(automation)
    claudeBackgroundNote(
      `catch up automation «${automation.name}»: one run for the one the Claude sign-in turned away`
    )
    const source = debt as AutomationRun
    const run = await ctx.runs.createRun(
      automation,
      source.scheduledFor,
      source.trigger,
      source.event,
      undefined,
      undefined,
      source
    )
    ctx.launch(automation, run, target)
  }

  private async giveUp(ctx: AutomationTriggerRunContext, debt: SignInDebt): Promise<void> {
    await ctx.runs.updateRun({
      runId: debt.id,
      status: debt.status,
      error: debt.error,
      signInRefusal: { ...debt.signInRefusal, settled: true }
    })
  }
}
