// Custom build (HX T2c, owner 10.12): the main-process side of «Always for this» — which rule a new
// held call falls under, and its Approve once the call is named. Anything in the way gives the call its
// card instead: the owner decides as usual.
import {
  matchStandingRule,
  type OutgoingStandingRule,
  type StandingRuleAction
} from '../../../shared/outgoing-approval/outgoing-standing-rules'
import type { OutgoingApprovalChoice } from '../../../shared/outgoing-approval/outgoing-approval-options'
import type { PulseApprovalOutcome } from '../../../shared/pulse-types'
import type { PulseDb } from '../pulse/pulse-db'
import type { OutgoingApprovalGate } from './outgoing-approval-gate'
import { standingRuleApplies, type OutgoingDecideDeps } from './outgoing-approval-decide'

/** The gate's lookup: live rules read fresh for each call. */
export function standingRuleLookup(
  db: () => PulseDb,
  now: () => number = Date.now
): (action: StandingRuleAction) => OutgoingStandingRule | null {
  return (action) => {
    const at = now()
    return matchStandingRule(action, db().outgoingRules.listLive(at), at)
  }
}

export function approveByStandingRule(
  deps: {
    db: () => PulseDb
    decideDeps: OutgoingDecideDeps
    gate: OutgoingApprovalGate
    decide: (
      id: string,
      outcome: PulseApprovalOutcome,
      text: string | undefined,
      choice: OutgoingApprovalChoice,
      by: { ruleId: string }
    ) => void
  },
  id: string,
  rule: OutgoingStandingRule
): void {
  try {
    // Why again: the call waited for its names; the rule may have expired or been removed meanwhile.
    const live = deps.db().outgoingRules.get(rule.id)
    if (live && live.expiresAt > Date.now() && standingRuleApplies(deps.decideDeps, id)) {
      deps.decide(id, 'approved', undefined, {}, { ruleId: rule.id })
      console.info(`[outgoing-approval] ${id} auto-approved by rule ${rule.id}`)
      return
    }
  } catch (error) {
    console.warn('[outgoing-approval] rule approve failed; the call gets its card:', id, error)
  }
  deps.gate.dropStandingRule(id)
}
