import { describe, expect, it } from 'vitest'
import type { InactiveAccountUsage } from './agent-usage/rate-limits/rate-limit-types'
import { nextClaudeAutoSwitch } from './claude-rejected-sign-in'
import { claudeAuthStopBellItems } from './pulse-bell'

const REJECTED_AT = 10_000_000
const NOW = REJECTED_AT + 5 * 60_000

function reading(
  accountId: string,
  usedPercent: number,
  over: { updatedAt?: number; status?: 'ok' | 'error' } = {}
): InactiveAccountUsage {
  const updatedAt = over.updatedAt ?? NOW - 60_000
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

function target(
  inactive: InactiveAccountUsage[],
  rejectedIds: string[] = ['a'],
  over: { stoppedOnSignIn?: number; lastAutoSwitchAt?: number } = {}
): string | null {
  const next = nextClaudeAutoSwitch({
    activeAccountId: 'a',
    inactive,
    rejected: rejectedIds.map((accountId) => ({ accountId, at: REJECTED_AT })),
    limitSuggestion: null,
    stoppedOnLimit: 0,
    stoppedOnSignIn: 1,
    lastAutoSwitchAt: null,
    now: NOW,
    ...over
  })
  return next?.suggestion.toAccountId ?? null
}

describe('switching away from a rejected sign-in', () => {
  it('goes to the account read since the rejection that has the most room', () => {
    expect(target([reading('b', 60), reading('c', 20)])).toBe('c')
  })

  it('stays put when no other sign-in is proven alive with room', () => {
    expect(target([])).toBeNull()
    expect(target([reading('b', 20, { updatedAt: REJECTED_AT - 1 })])).toBeNull()
    expect(target([reading('b', 20, { status: 'error' })])).toBeNull()
    expect(target([reading('b', 100)])).toBeNull()
  })

  it('never goes to an account whose own sign-in was rejected, though its usage reads fine', () => {
    expect(target([reading('b', 5), reading('c', 50)], ['a', 'b'])).toBe('c')
    expect(target([reading('b', 5)], ['a', 'b'])).toBeNull()
  })

  it('needs a stopped agent and waits out the cooldown shared with limit switches', () => {
    const spare = [reading('b', 20)]
    expect(target(spare, ['a'], { stoppedOnSignIn: 0 })).toBeNull()
    expect(target(spare, ['a'], { lastAutoSwitchAt: NOW - 9 * 60_000 })).toBeNull()
    expect(target(spare, ['a'], { lastAutoSwitchAt: NOW - 10 * 60_000 })).toBe('b')
  })

  it('keeps its card open after the stopped agents went on, naming both accounts', () => {
    const name = (id: string | null): string => `${id}@example.com`
    const [card] = claudeAuthStopBellItems([], [{ accountId: 'a', at: 1, movedTo: 'b' }], name)
    expect(card?.body).toContain('a@example.com to b@example.com')
    expect(claudeAuthStopBellItems([], [], name)).toEqual([])
  })

  it('does nothing while the active sign-in works', () => {
    expect(target([reading('c', 5)], ['b'])).toBeNull()
  })
})
