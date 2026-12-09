// Custom build (claude-background-pause): one answer to «may background work start now». Once the
// selected Claude account has used 95% of its weekly window, scheduled automations, HQ's background
// model calls and the launchd jobs hold off until the window resets — then they start again by
// themselves, because the pause lasts only while the reading's reset time is still ahead.
import type {
  InactiveAccountUsage,
  ProviderRateLimits
} from './agent-usage/rate-limits/rate-limit-types'
import { claudeLimitsAccountId } from './claude-limit-guard'

export const CLAUDE_BACKGROUND_PAUSE_PERCENT = 95

// Why: a reading with no reset time can only hold the pause while it is recent; an old one could
// otherwise keep background work off forever.
const NO_RESET_READING_MAX_AGE_MS = 6 * 60 * 60_000

export type ClaudeBackgroundPause = {
  weeklyPercent: number
  /** When the weekly window resets and background work starts again; null when the reading has none. */
  resumesAt: number | null
  accountId: string | null
  /** The owner turned this pause off by hand: the badge still shows it, background work runs. */
  overridden?: boolean
}

/** The pause one reading calls for, or null when background work may run. */
export function claudeBackgroundPauseFromReading(
  reading: ProviderRateLimits | null | undefined,
  now: number
): Omit<ClaudeBackgroundPause, 'accountId'> | null {
  const weekly = reading?.weekly
  if (!reading || !weekly || weekly.usedPercent < CLAUDE_BACKGROUND_PAUSE_PERCENT) {
    return null
  }
  if (weekly.resetsAt !== null) {
    return weekly.resetsAt > now
      ? { weeklyPercent: Math.round(weekly.usedPercent), resumesAt: weekly.resetsAt }
      : null
  }
  return now - reading.updatedAt <= NO_RESET_READING_MAX_AGE_MS
    ? { weeklyPercent: Math.round(weekly.usedPercent), resumesAt: null }
    : null
}

type ClaudeSelectedReadingInput = {
  reading: ProviderRateLimits | null | undefined
  inactive: readonly InactiveAccountUsage[] | undefined
  activeAccountId: string | null
}

/**
 * The selected account's reading. Background jobs run on the account Orca+ selected, so it is the main
 * reading when that names the account (or names none), else that account's inactive-account reading.
 */
export function claudeSelectedAccountReading(
  input: ClaudeSelectedReadingInput
): ProviderRateLimits | null {
  const readingAccount = input.reading ? claudeLimitsAccountId(input.reading) : undefined
  if (input.reading && (readingAccount === undefined || readingAccount === input.activeAccountId)) {
    return input.reading
  }
  return input.activeAccountId === null
    ? null
    : (input.inactive?.find((entry) => entry.accountId === input.activeAccountId)?.rateLimits ??
        null)
}

/** The selected account's pause. No reading of it → no pause: an unknown limit never stops work. */
export function claudeBackgroundPause(
  input: ClaudeSelectedReadingInput & { now: number }
): ClaudeBackgroundPause | null {
  const pause = claudeBackgroundPauseFromReading(claudeSelectedAccountReading(input), input.now)
  return pause ? { ...pause, accountId: input.activeAccountId } : null
}

/** «paused 95%» line the gate logs; launchd scripts write the same words. */
export function describeClaudeBackgroundPause(pause: ClaudeBackgroundPause): string {
  const until = pause.resumesAt === null ? 'unknown' : new Date(pause.resumesAt).toISOString()
  const line = `paused ${CLAUDE_BACKGROUND_PAUSE_PERCENT}% (weekly ${pause.weeklyPercent}%, until ${until})`
  return pause.overridden ? `${line}, turned off by hand` : line
}
