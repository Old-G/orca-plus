import { describe, expect, it } from 'vitest'
import type { InactiveAccountUsage } from './agent-usage/rate-limits/rate-limit-types'
import {
  claudeAccountsNotForAutoSwitch,
  nextClaudeSignInSwitch,
  withoutRejectedSignIns
} from './claude-rejected-sign-in'

const MINUTE = 60_000
const REJECTED_AT = 1_000 * MINUTE
const NOW = REJECTED_AT + 5 * MINUTE

function reading(
  accountId: string,
  usedPercent: number,
  over: { updatedAt?: number; status?: 'ok' | 'error' } = {}
): InactiveAccountUsage {
  const updatedAt = over.updatedAt ?? NOW - MINUTE
  return {
    accountId,
    updatedAt,
    isFetching: false,
    rateLimits: {
      provider: 'claude',
      session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt,
      error: null,
      status: over.status ?? 'ok'
    }
  }
}

/** An idle account: its access token lapsed, so its usage waits for the next Claude run. */
function waiting(
  accountId: string,
  loginExpiresAt: number | undefined,
  lastBars: { usedPercent: number; resetsAt: number } | null = null
): InactiveAccountUsage {
  const updatedAt = REJECTED_AT - 600 * MINUTE
  return {
    accountId,
    updatedAt,
    isFetching: false,
    rateLimits: {
      provider: 'claude',
      session: null,
      weekly: lastBars && { ...lastBars, windowMinutes: 10_080, resetDescription: null },
      updatedAt,
      error: 'Claude usage updates the next time Claude runs.',
      status: 'error',
      usageMetadata: { failureKind: 'stale-token', loginExpiresAt }
    }
  }
}

function target(
  inactive: InactiveAccountUsage[],
  over: Partial<Parameters<typeof nextClaudeSignInSwitch>[0]> & { rejectedIds?: string[] } = {}
): string | null | undefined {
  const { rejectedIds = ['a'], ...rest } = over
  return nextClaudeSignInSwitch({
    activeAccountId: 'a',
    inactive,
    rejected: rejectedIds.map((accountId) => ({ accountId, at: REJECTED_AT })),
    excluded: new Set<string>(),
    stoppedOnSignIn: 1,
    othersReadAt: NOW,
    lastAutoSwitchAt: null,
    now: NOW,
    ...rest
  })?.toAccountId
}

const ALIVE = NOW + 1_000 * MINUTE

describe('switching away from a rejected sign-in', () => {
  it('goes to the account read since the rejection that has the most room', () => {
    expect(target([waiting('d', ALIVE), reading('b', 60), reading('c', 20)])).toBe('c')
  })

  it('the night of 28-29 December: every other account waits for Claude to run', () => {
    expect(target([waiting('b', ALIVE), waiting('c', ALIVE)])).toBe('b')
    expect(target([waiting('b', NOW - 1), waiting('c', ALIVE)])).toBe('c')
  })

  it('a waiting account is taken only while its sign-in is known to be in date', () => {
    expect(target([waiting('b', undefined)])).toBeUndefined()
    expect(target([waiting('b', NOW)])).toBeUndefined()
  })

  it('a waiting account last read as spent is taken only once that window has reset', () => {
    const spent = (resetsAt: number) => [waiting('b', ALIVE, { usedPercent: 97, resetsAt })]
    expect(target(spent(NOW + MINUTE))).toBeUndefined()
    expect(target(spent(NOW - MINUTE))).toBe('b')
  })

  it('takes a waiting account only after the others were read, and none may still prove itself', () => {
    const night = [waiting('b', ALIVE)]
    expect(target(night, { othersReadAt: null })).toBeUndefined()
    expect(target(night, { othersReadAt: REJECTED_AT - 1 })).toBeUndefined()
    const readJustBefore = reading('c', 20, { updatedAt: REJECTED_AT - 1 })
    expect(target([...night, readJustBefore])).toBeUndefined()
    expect(target([...night, reading('c', 95)])).toBe('b')
  })

  it('stays put when no other sign-in is proven alive with room', () => {
    expect(target([])).toBeUndefined()
    expect(target([reading('b', 20, { updatedAt: REJECTED_AT - 1 })])).toBeUndefined()
    expect(target([reading('b', 20, { status: 'error' })])).toBeUndefined()
    expect(target([reading('b', 100)])).toBeUndefined()
  })

  it('never goes to an account that was itself rejected, however it reads', () => {
    const rejectedIds = ['a', 'b']
    expect(target([reading('b', 5), reading('c', 50)], { rejectedIds })).toBe('c')
    expect(target([waiting('b', ALIVE), waiting('c', ALIVE)], { rejectedIds })).toBe('c')
    expect(target([waiting('b', ALIVE)], { rejectedIds })).toBeUndefined()
  })

  it('skips an account the owner paused, or one signed in inside WSL, for the next best', () => {
    const excluded = claudeAccountsNotForAutoSwitch({
      claudeManagedAccounts: [
        { id: 'b' },
        { id: 'c', managedAuthRuntime: 'wsl' },
        { id: 'd', managedAuthRuntime: 'host' }
      ],
      pausedAccounts: { claude: ['b'], codex: ['d'] }
    })
    expect(target([reading('b', 5), reading('c', 5), reading('d', 50)], { excluded })).toBe('d')
    expect(target([waiting('b', ALIVE), waiting('c', ALIVE)], { excluded })).toBeUndefined()
  })

  it('needs a stopped agent and leaves ten minutes between switches', () => {
    for (const spare of [[reading('b', 20)], [waiting('b', ALIVE)]]) {
      expect(target(spare, { stoppedOnSignIn: 0 })).toBeUndefined()
      expect(target(spare, { lastAutoSwitchAt: NOW - 10 * MINUTE + 1 })).toBeUndefined()
      expect(target(spare, { lastAutoSwitchAt: NOW - 10 * MINUTE })).toBe('b')
    }
  })

  it('does nothing while the active sign-in works', () => {
    expect(target([reading('c', 5)], { rejectedIds: ['b'] })).toBeUndefined()
  })

  it('knows the system default sign-in, which usage lists under its own key', () => {
    const systemDefault = reading('claude-system-default', 5)
    expect(target([systemDefault])).toBeNull()
    expect(
      withoutRejectedSignIns([systemDefault, reading('b', 5)], [{ accountId: null, at: 1 }])
    ).toEqual([reading('b', 5)])
  })
})
