// Custom build (claude-limit-guard): accounts whose sign-in the API rejected, and where to go from one.
import type { InactiveAccountUsage } from './agent-usage/rate-limits/rate-limit-types'
import {
  shouldAutoSwitchClaudeAccount,
  suggestClaudeAccountSwitch,
  type ClaudeLimitSwitchSuggestion
} from './claude-limit-guard'

export type ClaudeRejectedSignIn = {
  /** Null: the system default sign-in. */
  accountId: string | null
  at: number
  /** Where the work went since; absent while no other account was selected. */
  movedTo?: string | null
}

const TARGET_READING_MAX_AGE_MS = 15 * 60_000

/** A usage reading does not repair a rejected sign-in, so such an account is never a target. */
export function withoutRejectedSignIns(
  inactive: readonly InactiveAccountUsage[],
  rejected: readonly ClaudeRejectedSignIn[]
): InactiveAccountUsage[] {
  return inactive.filter((entry) => !rejected.some((sign) => sign.accountId === entry.accountId))
}

/** The account to continue on once the active one's sign-in is rejected: read since then, with room. */
export function suggestClaudeSignInSwitch(input: {
  activeAccountId: string | null
  inactive: readonly InactiveAccountUsage[]
  rejected: readonly ClaudeRejectedSignIn[]
  now: number
}): ClaudeLimitSwitchSuggestion | null {
  const own = input.rejected.find((sign) => sign.accountId === input.activeAccountId)
  if (!own) {
    return null
  }
  return suggestClaudeAccountSwitch({
    activeAccountId: input.activeAccountId,
    active: null,
    // Why: a reading from before the rejection says nothing about whether that sign-in still works.
    inactive: withoutRejectedSignIns(input.inactive, input.rejected).filter(
      (entry) =>
        entry.rateLimits?.status === 'ok' &&
        entry.updatedAt > own.at &&
        input.now - entry.updatedAt <= TARGET_READING_MAX_AGE_MS
    ),
    now: input.now,
    limitStopObserved: true
  })
}

/** The switch to make now without asking; a limit and a rejected sign-in share one cooldown. */
export function nextClaudeAutoSwitch(input: {
  activeAccountId: string | null
  inactive: readonly InactiveAccountUsage[]
  rejected: readonly ClaudeRejectedSignIn[]
  limitSuggestion: ClaudeLimitSwitchSuggestion | null
  stoppedOnLimit: number
  stoppedOnSignIn: number
  lastAutoSwitchAt: number | null
  now: number
}): { suggestion: ClaudeLimitSwitchSuggestion; signInRejected: boolean } | null {
  const { limitSuggestion, stoppedOnLimit, stoppedOnSignIn, lastAutoSwitchAt, now } = input
  const maySwitch = (suggestion: ClaudeLimitSwitchSuggestion | null, stopped: number): boolean =>
    shouldAutoSwitchClaudeAccount({ suggestion, stoppedOnLimit: stopped, lastAutoSwitchAt, now })
  if (limitSuggestion && maySwitch(limitSuggestion, stoppedOnLimit)) {
    return { suggestion: limitSuggestion, signInRejected: false }
  }
  const suggestion = suggestClaudeSignInSwitch(input)
  return suggestion && maySwitch(suggestion, stoppedOnSignIn)
    ? { suggestion, signInRejected: true }
    : null
}
