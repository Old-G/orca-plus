// Custom build (claude-limit-guard): accounts whose sign-in the API rejected, and where to go from one.
import type { ClaudeManagedAccount } from './agent-accounts/managed-account-types'
import type { InactiveAccountUsage } from './agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from './agent-usage/rate-limits/without-reset-windows'
import { isClaudeUsageWaitingForClaude } from './agent-usage/status-copy/usage-waiting-for-cli'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from './agent-accounts/host-system-default-usage'
import {
  claudeFreePercent,
  claudeLimitStopIsAuth,
  claudeLimitStopOnBaseSignIn,
  CLAUDE_LIMIT_AUTO_SWITCH_COOLDOWN_MS,
  CLAUDE_LIMIT_SWITCH_THRESHOLD_PERCENT,
  type ClaudeLimitStoppedAgent
} from './claude-limit-guard'
import { readPausedAccountIds, type PausedAccounts } from './settings/paused-accounts'

export type ClaudeRejectedSignIn = {
  /** Null: the system default sign-in. */
  accountId: string | null
  at: number
  /** Where the work went since; absent while no other account was selected. */
  movedTo?: string | null
  /** When the selection last changed since the rejection; saved, so a restart keeps the pause. */
  switchedAt?: number
}

const TARGET_READING_MAX_AGE_MS = 15 * 60_000

function selectableId(usageId: string): string | null {
  return usageId === HOST_SYSTEM_DEFAULT_USAGE_IDS.claude ? null : usageId
}

/** A usage reading does not repair a rejected sign-in, so such an account is never a target. */
export function withoutRejectedSignIns(
  inactive: readonly InactiveAccountUsage[],
  rejected: readonly ClaudeRejectedSignIn[]
): InactiveAccountUsage[] {
  return inactive.filter(
    (entry) => !rejected.some((sign) => sign.accountId === selectableId(entry.accountId))
  )
}

/** Agents a switch of this machine's account would help; one on a remote host is not among them. */
export function claudeStopsOnSignIn(
  stops: readonly ClaudeLimitStoppedAgent[],
  activeAccountId: string | null
): number {
  return stops.filter(
    (stop) =>
      claudeLimitStopIsAuth(stop) &&
      claudeLimitStopOnBaseSignIn(stop) &&
      !stop.accountUnknown &&
      stop.accountId === activeAccountId
  ).length
}

/** Accounts no switch may pick by itself: paused by the owner, or signed in inside WSL. */
export function claudeAccountsNotForAutoSwitch(settings: {
  claudeManagedAccounts?: readonly Pick<ClaudeManagedAccount, 'id' | 'managedAuthRuntime'>[]
  pausedAccounts?: PausedAccounts
}): Set<string> {
  const excluded = readPausedAccountIds(settings, 'claude')
  for (const account of settings.claudeManagedAccounts ?? []) {
    if (account.managedAuthRuntime === 'wsl') {
      excluded.add(account.id)
    }
  }
  return excluded
}

function hasRoom(entry: InactiveAccountUsage, now: number): boolean {
  const free = entry.rateLimits && claudeFreePercent(withoutResetWindows(entry.rateLimits, now))
  return (free ?? 100) > 100 - CLAUDE_LIMIT_SWITCH_THRESHOLD_PERCENT
}

/** Its usage waits for Claude to run, and its sign-in is known to be in date. */
function waitsForClaudeAlive(entry: InactiveAccountUsage, now: number): boolean {
  const limits = entry.rateLimits
  return (
    limits?.status === 'error' &&
    isClaudeUsageWaitingForClaude(limits) &&
    (limits.usageMetadata?.loginExpiresAt ?? 0) > now
  )
}

/** Where to continue once the active account's sign-in is rejected, without asking; null = stay. */
export function nextClaudeSignInSwitch(input: {
  activeAccountId: string | null
  inactive: readonly InactiveAccountUsage[]
  rejected: readonly ClaudeRejectedSignIn[]
  /** See `claudeAccountsNotForAutoSwitch`. */
  excluded: ReadonlySet<string>
  stoppedOnSignIn: number
  /** When the last finished read of the other accounts began. */
  othersReadAt: number | null
  /** Shared with switches on a limit. */
  lastAutoSwitchAt: number | null
  now: number
}): { toAccountId: string | null } | null {
  const { activeAccountId, rejected, othersReadAt, now } = input
  const lastSwitchAt = Math.max(
    input.lastAutoSwitchAt ?? -Infinity,
    ...rejected.map((sign) => sign.switchedAt ?? -Infinity)
  )
  const own = rejected.find((sign) => sign.accountId === activeAccountId)
  if (
    !own ||
    input.stoppedOnSignIn === 0 ||
    now - lastSwitchAt < CLAUDE_LIMIT_AUTO_SWITCH_COOLDOWN_MS
  ) {
    return null
  }
  const candidates = withoutRejectedSignIns(input.inactive, rejected).filter(
    (entry) => !input.excluded.has(entry.accountId) && hasRoom(entry, now)
  )
  const readable = candidates
    .filter(
      (entry) =>
        entry.rateLimits?.status === 'ok' && now - entry.updatedAt <= TARGET_READING_MAX_AGE_MS
    )
    .map((entry) => ({ entry, free: entry.rateLimits && claudeFreePercent(entry.rateLimits) }))
    .filter((reading): reading is typeof reading & { free: number } => reading.free !== null)
    .sort((a, b) => b.free - a.free)
  // Why: a reading from before the rejection says nothing about whether that sign-in still works.
  const proven = readable.find(({ entry }) => entry.updatedAt > own.at)
  if (proven) {
    return { toAccountId: selectableId(proven.entry.accountId) }
  }
  if (readable.length > 0 || othersReadAt === null || othersReadAt < own.at) {
    return null
  }
  const waiting = candidates.find((entry) => waitsForClaudeAlive(entry, now))
  return waiting ? { toAccountId: selectableId(waiting.accountId) } : null
}
