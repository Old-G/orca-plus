// Custom build (outgoing-standing-rules, HX T2c, owner 10.12): «Always for this» on an Approve card — the
// same action to the same addressee goes on without a card for 30 days. Only plain messages qualify:
// a delete, a push, a shell or HTTP call, or a call without an addressee always keeps its card.
import { parseClickUpTaskReference } from '../clickup-task-reference'
import type { PulseDraftKind } from '../pulse-types'

export const STANDING_RULE_DAYS = 30
export const STANDING_RULE_TTL_MS = STANDING_RULE_DAYS * 24 * 60 * 60 * 1000

export type OutgoingStandingRule = {
  id: string
  service: string
  operation: string
  /** The addressee exactly as the call names it (action.target): channel, user, task. */
  target: string
  createdAt: number
  expiresAt: number
  /** The draft whose Approve made it. */
  createdFromDraft: string | null
}

export type StandingRuleAction = {
  service: string
  operation: string
  target: string | null
  draftKind: PulseDraftKind
  /** A call without editable text is not a message (a command, a raw request). */
  editField: string | null
}

const RULE_KINDS: ReadonlySet<PulseDraftKind> = new Set(['message', 'clickup-comment'])
// Why by name too: a classifier change must not let a destructive or prod call ride a message rule.
const NEVER_SERVICES = /^(?:git|ssh|http|shell|bash|gh|glab|docker|kubectl|scp|rsync)$/i
const NEVER_OPERATIONS =
  /\b(?:delete|remove|archive|trash|destroy|drop|purge|force|push|deploy|merge|refund|charge|pay)\b/i

function cleanTarget(target: string | null): string | null {
  const trimmed = target?.trim()
  return trimmed ? trimmed : null
}

/** Why native only (HX T2e): a custom id (DEV-1) is unique only inside its workspace, and Orca+ cannot
 *  see which workspace the ClickUp tool posts to; a native task id names one task everywhere. */
function isNativeClickUpTask(target: string): boolean {
  return /^[0-9a-z]+$/.test(target) && parseClickUpTaskReference(target)?.custom === false
}

/** Whether «Always for this» may be offered for (and later match) this action. */
export function isStandingRuleEligible(action: StandingRuleAction): boolean {
  const target = cleanTarget(action.target)
  return (
    target !== null &&
    (action.draftKind !== 'clickup-comment' || isNativeClickUpTask(target)) &&
    action.editField !== null &&
    RULE_KINDS.has(action.draftKind) &&
    Boolean(action.service) &&
    Boolean(action.operation) &&
    !NEVER_SERVICES.test(action.service.trim()) &&
    !NEVER_OPERATIONS.test(action.operation)
  )
}

/** The live rule that lets this action pass without a card: same service, operation and target. */
export function matchStandingRule(
  action: StandingRuleAction,
  rules: readonly OutgoingStandingRule[],
  now: number
): OutgoingStandingRule | null {
  if (!isStandingRuleEligible(action)) {
    return null
  }
  const target = cleanTarget(action.target)
  return (
    rules.find(
      (rule) =>
        rule.expiresAt > now &&
        rule.service === action.service &&
        rule.operation === action.operation &&
        rule.target === target
    ) ?? null
  )
}
