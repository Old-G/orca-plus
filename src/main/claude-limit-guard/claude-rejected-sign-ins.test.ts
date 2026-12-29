import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { InactiveAccountUsage } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../shared/agent-accounts/host-system-default-usage'
import {
  nextClaudeSignInSwitch,
  rejectedClaudeUsageIds
} from '../../shared/claude-rejected-sign-in'
import {
  claudeNamesOfOneLogin,
  createClaudeRejectedSignIns,
  createClaudeRejectedSignInsFile
} from './claude-rejected-sign-ins'

function setup() {
  const signedInAt = new Map<string | null, number | null>([
    ['a', 1],
    ['b', 1],
    [null, null]
  ])
  const rejected = createClaudeRejectedSignIns({
    signedInAt: (id) => signedInAt.get(id),
    onChanged: vi.fn()
  })
  return { rejected, signedInAt }
}

describe('claude rejected sign-ins', () => {
  it('keeps an account through a switch and names where the work went', () => {
    const { rejected } = setup()
    rejected.reject('a', 100, 'a')
    rejected.reject('a', 200, 'a')
    rejected.switchedTo('b', 250)
    rejected.reject('a', 300, 'b')
    rejected.refresh()
    expect(rejected.list()).toEqual([{ accountId: 'a', at: 100, movedTo: 'b', switchedAt: 250 }])
  })

  it('a refusal first seen after the switch names the account selected now', () => {
    const { rejected } = setup()
    rejected.reject('a', 100, 'b')
    expect(rejected.list()).toEqual([{ accountId: 'a', at: 100, movedTo: 'b' }])
  })

  it('selecting the account back does not repair it', () => {
    const { rejected } = setup()
    rejected.reject('a', 100, 'a')
    rejected.switchedTo('b', 150)
    rejected.switchedTo('a', 200)
    // Also a switch that failed and was rolled back: the work is not on b.
    expect(rejected.list()).toEqual([{ accountId: 'a', at: 100, switchedAt: 200 }])
    rejected.reject('a', 300, 'a')
    rejected.reject('a', 400, 'a')
    expect(rejected.list()).toEqual([{ accountId: 'a', at: 300, switchedAt: 200 }])
  })

  it('lets go once the account signed in again, answered, was removed, or the owner says so', () => {
    const { rejected, signedInAt } = setup()
    const rejectAll = (): void => ['a', 'b', null].forEach((id) => rejected.reject(id, 100, id))
    rejectAll()
    signedInAt.set('a', 150)
    signedInAt.delete('b')
    rejected.refresh()
    expect(rejected.list()).toEqual([{ accountId: null, at: 100 }])
    rejected.answered(null, 100 + 60_000)
    expect(rejected.list()).toHaveLength(1)
    rejected.answered(null, 100 + 6 * 60_000)
    expect(rejected.list()).toEqual([])
    rejectAll()
    rejected.clear()
    expect(rejected.list()).toEqual([])
  })

  it('a refused login is refused under every name it has, until an agent on any of them is answered', () => {
    const accounts = [
      { id: 'a' },
      { id: 'b' },
      { id: 'c' },
      { id: 'w', managedAuthRuntime: 'wsl' as const }
    ]
    // a, b and the WSL account name the system default's login; c has its own.
    let covered = ['a', 'b', 'w']
    const rejected = createClaudeRejectedSignIns({
      signedInAt: () => 1,
      otherNames: (id) => claudeNamesOfOneLogin(id, accounts, (each) => covered.includes(each)),
      onChanged: vi.fn()
    })
    const refused = (): string[] => [...rejectedClaudeUsageIds(rejected.list())].sort()
    const systemDefault = HOST_SYSTEM_DEFAULT_USAGE_IDS.claude

    rejected.reject('a', 100, 'c')
    expect(refused()).toEqual(['a', 'b', systemDefault].sort())
    rejected.answered('c', 100 + 6 * 60_000)
    expect(refused()).toHaveLength(3)
    rejected.answered(null, 100 + 6 * 60_000)
    expect(refused()).toEqual([])

    rejected.reject(null, 100, 'c')
    expect(refused()).toEqual(['a', 'b', systemDefault].sort())
    // The owner signed a in separately.
    covered = ['b', 'w']
    expect(refused()).toEqual(['b', systemDefault].sort())
    rejected.clear()

    rejected.reject('c', 100, 'a')
    expect(refused()).toEqual(['c'])
  })

  it.each(['signed in separately', 'removed'])(
    'the system default stays refused when the account it was refused under is %s',
    (how) => {
      const folder = mkdtempSync(join(tmpdir(), 'rejected-sign-ins-'))
      try {
        let sharing = true
        let signedInAt: number | undefined = 1
        const deps = {
          signedInAt: (id: string | null) => (id === null ? null : signedInAt),
          otherNames: (id: string | null) =>
            claudeNamesOfOneLogin(id, [{ id: 'a' }], () => sharing),
          file: createClaudeRejectedSignInsFile(join(folder, 'rejected.json')),
          onChanged: vi.fn()
        }
        createClaudeRejectedSignIns(deps).reject('a', 100, 'a')
        const restarted = createClaudeRejectedSignIns(deps)
        sharing = false
        signedInAt = how === 'removed' ? undefined : 150
        restarted.refresh()
        restarted.refresh()
        const refused = [...rejectedClaudeUsageIds(restarted.list())]
        expect(refused).toEqual([HOST_SYSTEM_DEFAULT_USAGE_IDS.claude])
        restarted.answered(null, 100 + 60_000)
        expect(restarted.list()).toHaveLength(1)
        restarted.answered(null, 100 + 6 * 60_000)
        expect(restarted.list()).toEqual([])
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    }
  )

  it('survives a restart of the app', () => {
    const folder = mkdtempSync(join(tmpdir(), 'rejected-sign-ins-'))
    try {
      const file = createClaudeRejectedSignInsFile(join(folder, 'rejected.json'))
      const deps = { signedInAt: () => 1, file, onChanged: vi.fn() }
      const at = 1_000 * 60_000
      createClaudeRejectedSignIns(deps).reject('a', at, 'a')
      const restarted = createClaudeRejectedSignIns(deps)
      restarted.answered('a', at + 60_000)
      restarted.switchedTo(null, at + 90_000)
      expect(createClaudeRejectedSignIns(deps).list()).toEqual([
        { accountId: 'a', at, movedTo: null, switchedAt: at + 90_000 }
      ])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('the next account refuses too: ten minutes later the work goes to the third, never back', () => {
    const { rejected } = setup()
    const start = 1_000 * 60_000
    const waiting = (accountId: string): InactiveAccountUsage => ({
      accountId,
      updatedAt: 1,
      isFetching: false,
      rateLimits: {
        provider: 'claude',
        session: null,
        weekly: null,
        updatedAt: 1,
        error: 'waits',
        status: 'error',
        usageMetadata: { failureKind: 'stale-token', loginExpiresAt: start * 2 }
      }
    })
    const next = (activeAccountId: string, lastAutoSwitchAt: number | null, now: number) =>
      nextClaudeSignInSwitch({
        activeAccountId,
        inactive: ['a', 'b', 'c'].filter((id) => id !== activeAccountId).map(waiting),
        rejected: rejected.list(),
        settings: {},
        stoppedOnSignIn: 1,
        othersReadAt: now,
        lastAutoSwitchAt,
        now
      })?.toAccountId
    rejected.reject('a', start, 'a')
    expect(next('a', null, start)).toBe('b')
    rejected.switchedTo('b', start)
    rejected.reject('b', start + 60_000, 'b')
    expect(next('b', start, start + 9 * 60_000)).toBeUndefined()
    // A restart forgets the window's own last switch; the saved one still counts.
    expect(next('b', null, start + 9 * 60_000)).toBeUndefined()
    expect(next('b', null, start + 10 * 60_000)).toBe('c')
    rejected.switchedTo('c', start + 10 * 60_000)
    rejected.reject('c', start + 11 * 60_000, 'c')
    expect(next('c', start + 10 * 60_000, start + 60 * 60_000)).toBeUndefined()
  })
})
