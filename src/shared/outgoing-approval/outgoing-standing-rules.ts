// Custom build (outgoing-standing-rules, HX T2c, owner 10.12): «Always for this» on an Approve card — the
// same action to the same addressee goes on without a card for 30 days. Only plain messages qualify:
// a delete, a push, a shell or HTTP call, or a call without an addressee always keeps its card.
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
  /** 'top-level' when it was kept from a post outside any thread (HX T11c); null for a rule saved
   *  before that mark existed — such a rule never matches. */
  scope: StandingRuleScope | null
}

export const STANDING_RULE_TOP_LEVEL = 'top-level'
export type StandingRuleScope = typeof STANDING_RULE_TOP_LEVEL

export type StandingRuleAction = {
  service: string
  operation: string
  target: string | null
  draftKind: PulseDraftKind
  /** A call without editable text is not a message (a command, a raw request). */
  editField: string | null
  /** A ClickUp comment's `entity_type` (task, list, view…); absent means a task. */
  entityType?: unknown
  /** A Slack call's `thread_ts`: any thread means no rule (HX T11b). */
  threadTs?: unknown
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

// Why any thread, the call's own or one picked on the card (HX T11b, owner 11.12): a rule names the
// channel only, so a rule kept from a thread reply would pass a top-level post there too. Only a
// top-level post keeps or matches a rule; a reply in a thread always gets its card.
function inThread(threadTs: unknown): boolean {
  return threadTs !== undefined && threadTs !== null && String(threadTs).trim() !== ''
}

/** Whether «Always for this» may be offered for (and later match) this action. */
export function isStandingRuleEligible(action: StandingRuleAction): boolean {
  return (
    cleanTarget(action.target) !== null &&
    !inThread(action.threadTs) &&
    action.editField !== null &&
    RULE_KINDS.has(action.draftKind) &&
    Boolean(action.service) &&
    Boolean(action.operation) &&
    !NEVER_SERVICES.test(action.service.trim()) &&
    !NEVER_OPERATIONS.test(action.operation) &&
    // Why: a ClickUp Chat reply names its thread by parent_message_id, which a channel rule cannot see.
    !(/clickup/i.test(action.service) && /\bchat\b/.test(action.operation)) &&
    // Why: a ClickUp comment's rule is its task id (owner 11.12); a list or view comment is not one.
    (action.draftKind !== 'clickup-comment' ||
      action.entityType === undefined ||
      action.entityType === null ||
      action.entityType === 'task')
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
        // Why (HX T11c): a rule saved before the mark may come from a thread reply; it names the
        // channel only, so it would pass a top-level post there. Unproven → the card, row kept.
        rule.scope === STANDING_RULE_TOP_LEVEL &&
        rule.expiresAt > now &&
        rule.service === action.service &&
        rule.operation === action.operation &&
        rule.target === target
    ) ?? null
  )
}
