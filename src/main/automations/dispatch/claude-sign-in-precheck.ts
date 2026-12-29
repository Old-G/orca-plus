// Custom build (sign-in-catch-up): a precheck that passed before Claude turned the run away counts for
// the catch-up, so what it does is done once — but only the same command in the same place.
import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  AutomationPrecheckResult,
  ReadonlyAutomationRun
} from '../../../shared/automations/history/automation-run'
import { didAutomationPrecheckPass } from '../../../shared/automations/launch/automation-precheck'

export function automationPrecheckPlace(
  automation: Pick<Automation, 'executionTargetType' | 'executionTargetId'>,
  cwd: string
): string {
  return `${automation.executionTargetType === 'ssh' ? automation.executionTargetId : 'local'}:${cwd}`
}

/** `none`: the refused run had no precheck. `changed`: only the owner can decide to start it again. */
export function refusedRunPrecheck(
  automation: Automation,
  cwd: string,
  refused: ReadonlyAutomationRun
): AutomationPrecheckResult | 'none' | 'changed' {
  const result = refused.precheckResult
  if (!result) {
    return 'none'
  }
  return didAutomationPrecheckPass(result) &&
    result.command === automation.precheck?.command &&
    result.place === automationPrecheckPlace(automation, cwd)
    ? result
    : 'changed'
}
