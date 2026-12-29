import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { InactiveAccountUsage } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { nextClaudeLimitSwitch, nextClaudeSignInSwitch } from '../../shared/claude-rejected-sign-in'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { ClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../claude-accounts/sign-in/claude-account-folder'
import {
  createClaudeRejectedSignIns,
  createClaudeRejectedSignInsFile
} from './claude-rejected-sign-ins'

const separateLogins = {
  loginOf: (id: string | null) => id,
  accountIds: () => ['a', 'b', 'c']
}

function setup() {
  const signedInAt = new Map<string | null, number | null>([
    ['a', 1],
    ['b', 1],
    [null, null]
  ])
  const rejected = createClaudeRejectedSignIns({
    ...separateLogins,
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
    expect(rejected.list()).toEqual([
      { accountId: 'a', names: ['a'], at: 100, movedTo: 'b', switchedAt: 250 }
    ])
  })

  it('a refusal first seen after the switch names the account selected now', () => {
    const { rejected } = setup()
    rejected.reject('a', 100, 'b')
    expect(rejected.list()).toEqual([{ accountId: 'a', names: ['a'], at: 100, movedTo: 'b' }])
  })

  it('selecting the account back does not repair it', () => {
    const { rejected } = setup()
    rejected.reject('a', 100, 'a')
    rejected.switchedTo('b', 150)
    rejected.switchedTo('a', 200)
    // Also a switch that failed and was rolled back: the work is not on b.
    expect(rejected.list()).toEqual([{ accountId: 'a', names: ['a'], at: 100, switchedAt: 200 }])
    rejected.reject('a', 300, 'a')
    rejected.reject('a', 400, 'a')
    expect(rejected.list()).toEqual([{ accountId: 'a', names: ['a'], at: 300, switchedAt: 200 }])
  })

  it('lets go once the account signed in again, answered, was removed, or the owner says so', () => {
    const { rejected, signedInAt } = setup()
    const rejectAll = (): void => ['a', 'b', null].forEach((id) => rejected.reject(id, 100, id))
    rejectAll()
    signedInAt.set('a', 150)
    signedInAt.delete('b')
    rejected.refresh()
    expect(rejected.list()).toEqual([{ accountId: null, names: [null], at: 100 }])
    rejected.answered(null, 100 + 60_000)
    expect(rejected.list()).toHaveLength(1)
    rejected.answered(null, 100 + 6 * 60_000)
    expect(rejected.list()).toEqual([])
    rejectAll()
    rejected.clear()
    expect(rejected.list()).toEqual([])
  })

  it('survives a restart of the app', () => {
    const folder = mkdtempSync(join(tmpdir(), 'rejected-sign-ins-'))
    try {
      const file = createClaudeRejectedSignInsFile(join(folder, 'rejected.json'))
      const deps = { ...separateLogins, signedInAt: () => 1, file, onChanged: vi.fn() }
      const at = 1_000 * 60_000
      createClaudeRejectedSignIns(deps).reject('a', at, 'a')
      const restarted = createClaudeRejectedSignIns(deps)
      restarted.answered('a', at + 60_000)
      restarted.switchedTo(null, at + 90_000)
      expect(createClaudeRejectedSignIns(deps).list()).toEqual([
        { accountId: 'a', names: ['a'], at, movedTo: null, switchedAt: at + 90_000 }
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

const REFUSED_AT = 1_000 * 60_000
const LATER = REFUSED_AT + 6 * 60_000
const NAMES = ['mine', 'system default', 'other'] as const
type Name = (typeof NAMES)[number]
const idOf = (name: Name): string | null => (name === 'system default' ? null : name)

/** Real sign-in folders: `mine` runs on the system default's login or has its own; `other` is
 *  someone else's. */
function withLogins(
  layout: { systemDefault: string; mineSignedIn: boolean },
  run: (kit: {
    store: () => ReturnType<typeof createClaudeRejectedSignIns>
    signIn: (id: string) => void
    moveToWsl: (id: string) => void
    remove: (id: string) => void
    mayBePicked: (store: ReturnType<typeof createClaudeRejectedSignIns>, name: Name) => boolean
  }) => void
): void {
  const root = mkdtempSync(join(tmpdir(), 'rejected-logins-'))
  try {
    const settings = getDefaultSettings(root)
    settings.claudeManagedAccounts = ['mine', 'other'].map((id) => ({
      id,
      email: `${id}@example.test`,
      authMethod: 'subscription-oauth',
      managedAuthPath: '',
      createdAt: 1,
      lastAuthenticatedAt: 1,
      updatedAt: 1
    }))
    const router = new ClaudeProfileRouter({
      getSettings: () => settings,
      dataRoot: root,
      userHome: root,
      env: {}
    })
    const writeLogin = (home: string | undefined, person: string): void => {
      if (home) {
        mkdirSync(home, { recursive: true })
      }
      writeFileSync(
        claudeStateFile(home, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${person}@example.test` } })
      )
    }
    const find = (id: string | null) =>
      settings.claudeManagedAccounts.find((account) => account.id === id)
    const signIn = (id: string): void => {
      writeLogin(router.accountHome(id), id)
      const account = find(id)
      if (account) {
        account.lastAuthenticatedAt = LATER
      }
    }
    writeLogin(router.userConfigDir(), layout.systemDefault)
    writeLogin(router.accountHome('other'), 'other')
    if (layout.mineSignedIn) {
      writeLogin(router.accountHome('mine'), 'mine')
    }
    const file = createClaudeRejectedSignInsFile(join(root, 'rejected.json'))
    run({
      store: () =>
        createClaudeRejectedSignIns({
          signedInAt: (id) => (id === null ? null : find(id)?.lastAuthenticatedAt),
          loginOf: (id) => router.loginOf(id),
          accountIds: () => settings.claudeManagedAccounts.map((account) => account.id),
          file,
          onChanged: vi.fn()
        }),
      signIn,
      moveToWsl: (id) => Object.assign(find(id) ?? {}, { managedAuthRuntime: 'wsl' }),
      remove: (id) => {
        settings.claudeManagedAccounts = settings.claudeManagedAccounts.filter(
          (account) => account.id !== id
        )
      },
      mayBePicked: (store, name) =>
        nextClaudeLimitSwitch({
          activeAccountId: 'spent',
          active: null,
          inactive: [
            {
              accountId: idOf(name) ?? 'claude-system-default',
              updatedAt: LATER,
              isFetching: false,
              rateLimits: {
                provider: 'claude',
                session: {
                  usedPercent: 5,
                  windowMinutes: 300,
                  resetsAt: null,
                  resetDescription: null
                },
                weekly: null,
                updatedAt: LATER,
                error: null,
                status: 'ok'
              }
            }
          ],
          rejected: store.list(),
          settings: {},
          stoppedOnLimit: 1,
          readingNow: LATER,
          lastAutoSwitchAt: null,
          now: LATER
        }) !== null
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const SHARED = { systemDefault: 'mine', mineSignedIn: false }
const OWN_SAME_PERSON = { systemDefault: 'mine', mineSignedIn: true }
const OWN_STRANGER = { systemDefault: 'stranger', mineSignedIn: true }

describe('one login under two names', () => {
  it.each([
    { layout: SHARED, refused: 'mine', blocked: ['mine', 'system default'] },
    { layout: SHARED, refused: 'system default', blocked: ['mine', 'system default'] },
    { layout: SHARED, refused: 'other', blocked: ['other'] },
    { layout: OWN_SAME_PERSON, refused: 'mine', blocked: ['mine'] },
    { layout: OWN_SAME_PERSON, refused: 'system default', blocked: ['system default'] },
    { layout: OWN_SAME_PERSON, refused: 'other', blocked: ['other'] },
    { layout: OWN_STRANGER, refused: 'mine', blocked: ['mine'] },
    { layout: OWN_STRANGER, refused: 'system default', blocked: ['system default'] },
    { layout: OWN_STRANGER, refused: 'other', blocked: ['other'] }
  ] as const)(
    '$layout: a refusal of $refused blocks $blocked, and an answer lifts it under those names only',
    ({ layout, refused, blocked }) => {
      for (const answered of NAMES) {
        withLogins(layout, ({ store, mayBePicked }) => {
          const signIns = store()
          signIns.reject(idOf(refused), REFUSED_AT, 'spent')
          expect(NAMES.filter((name) => !mayBePicked(signIns, name))).toEqual(blocked)
          signIns.answered(idOf(answered), LATER)
          const lifted = blocked.some((name) => name === answered)
          expect(NAMES.filter((name) => !mayBePicked(signIns, name))).toEqual(lifted ? [] : blocked)
        })
      }
    }
  )

  it.each(['mine', 'system default'] as const)(
    'a separate sign-in or removal of the account repairs its own login, not the shared one refused under %s',
    (refused) => {
      for (const repair of ['signIn', 'remove'] as const) {
        for (const layout of [SHARED, OWN_STRANGER]) {
          withLogins(layout, (kit) => {
            kit.store().reject(idOf(refused), REFUSED_AT, 'spent')
            const signIns = kit.store()
            kit[repair]('mine')
            signIns.refresh()
            const stillRefused = layout === SHARED || refused === 'system default'
            expect(kit.mayBePicked(signIns, 'system default')).toBe(!stillRefused)
            expect(kit.mayBePicked(signIns, 'mine')).toBe(true)
          })
        }
      }
    }
  )

  it('an account inside WSL never shares the login of this machine', () => {
    withLogins(SHARED, ({ store, moveToWsl, mayBePicked }) => {
      moveToWsl('mine')
      const signIns = store()
      signIns.reject('mine', REFUSED_AT, 'spent')
      expect(mayBePicked(signIns, 'system default')).toBe(true)
    })
  })

  it('a switch between two names of one login is not a move away from it', () => {
    withLogins(SHARED, ({ store }) => {
      const signIns = store()
      signIns.reject('mine', REFUSED_AT, null)
      expect(signIns.list()[0]).not.toHaveProperty('movedTo')
      signIns.switchedTo('mine', LATER)
      expect(signIns.list()[0].movedTo).toBeUndefined()
      signIns.switchedTo('other', LATER)
      expect(signIns.list()[0].movedTo).toBe('other')
    })
  })
})
