import { execFile, execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { expect, it, vi } from 'vitest'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { withSignOutVerdict } from '../../rate-limits/service/service-result-policy'
import {
  activeCooldownKeys,
  clearFallbackCooldownsAfterReadings
} from '../../../shared/settings/account-fallback-cooldowns'
import {
  claudeHomeBillsApiKey,
  isSameFileInEveryFolder
} from '../../claude-accounts/claude-account-billing'
import { readClaudeGlobalConfig } from '../../claude/configuration/claude-global-config'
import { readClaudeSettingsFile } from '../../rate-limits/providers/claude/claude-settings-proxy'
import { claudeChatFolders } from '../../claude-limit-guard/claude-stopped-folders'
import { resolveNextHostAccount, selectNextHostAccount } from './next-account-resolution'

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof fsPromises>())
}))

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

function sessionReading(
  accountId: string | null,
  usedPercent: number,
  resetHours: number,
  updatedAt = NOW
): ProviderRateLimits {
  return {
    provider: 'claude',
    updatedAt,
    status: 'ok',
    error: null,
    session: {
      usedPercent,
      resetsAt: NOW + resetHours * HOUR,
      windowMinutes: 300,
      resetDescription: null
    },
    weekly: null,
    usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
  }
}

async function withClaudeAccounts(
  ids: readonly string[],
  order: readonly string[],
  run: (input: {
    homeOf: (id: string) => string
    systemHome: string
    transcriptPath: string
    settings: ReturnType<typeof getDefaultSettings>
  }) => Promise<void>
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-resolver-'))
  const settings = getDefaultSettings(root)
  settings.claudeManagedAccounts = ids.map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: NOW,
    lastAuthenticatedAt: NOW,
    updatedAt: NOW
  }))
  settings.providerAccountOrder = { claude: [...order] }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  const systemHome = router.systemDefaultHome()
  const projects = join(systemHome, 'projects')
  const transcriptPath = join(projects, 'fixture.jsonl')
  try {
    await mkdir(projects, { recursive: true })
    await writeFile(transcriptPath, '{}\n')
    for (const id of ids) {
      const loginHome = id === 'covered' ? systemHome : router.accountHome(id)
      await mkdir(loginHome, { recursive: true })
      await writeFile(
        claudeStateFile(loginHome, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
      )
      await writeFile(
        join(loginHome, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
      )
      if (loginHome !== systemHome) {
        await symlink(projects, join(loginHome, 'projects'), 'junction')
      }
    }
    installClaudeProfileRouter(router)
    await run({
      homeOf: (id) => (id === 'covered' ? systemHome : router.accountHome(id)),
      systemHome,
      transcriptPath,
      settings
    })
  } finally {
    installClaudeProfileRouter(undefined)
    await rm(root, { recursive: true, force: true })
  }
}

it('selects later accounts in order wrapping around, honors cooldowns and fresh vetoes, and admits unknown destinations', async () => {
  await withClaudeAccounts(
    ['a', 'b', 'c'],
    ['a', 'b', 'c'],
    async ({ homeOf, transcriptPath, settings }) => {
      const affected = [
        {
          record: agentSessionRecordFixture({
            sessionId: 'cut-chat',
            accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('b') }
          }),
          transcriptPath
        }
      ]
      // Starting on b picks c before wrapping to a, even with no usage observations (unknown is eligible).
      await expect(
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: undefined,
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })
      ).resolves.toMatchObject({ id: 'c' })

      // Cooldown on c wraps to a.
      await expect(
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: undefined,
          cooldowns: { c: NOW + HOUR },
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })
      ).resolves.toMatchObject({ id: 'a' })

      // Fresh spent reading vetoes c and falls through to unknown a; stale spent reading does not veto c.
      const freshSpentC = indexAccountUsageObservations(null, [
        { accountId: 'c', rateLimits: sessionReading('c', 100, 2, NOW) }
      ])
      await expect(
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: freshSpentC,
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })
      ).resolves.toMatchObject({ id: 'a' })

      const pickFromB = (
        observations: Parameters<typeof selectNextHostAccount>[0]['observations'],
        cooldowns?: Record<string, number>
      ) =>
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations,
          cooldowns,
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })
      // Usage only falls at a reset: an old reading still vetoes until its spent window resets...
      const staleSpentC = (resetHours: number) =>
        indexAccountUsageObservations(null, [
          {
            accountId: 'c',
            rateLimits: sessionReading('c', 100, resetHours, NOW - 10 * HOUR)
          }
        ])
      const c = settings.claudeManagedAccounts!.find((account) => account.id === 'c')!
      c.lastAuthenticatedAt = NOW - 20 * HOUR
      await expect(pickFromB(staleSpentC(2))).resolves.toMatchObject({ id: 'a' })
      // A spent weekly window with no reset beside it does not hide the session's known reset.
      const unknownWeekly = sessionReading('c', 100, 2, NOW - 10 * HOUR)
      unknownWeekly.weekly = {
        usedPercent: 100,
        resetsAt: null,
        windowMinutes: 10080,
        resetDescription: null
      }
      await expect(
        pickFromB(
          indexAccountUsageObservations(null, [{ accountId: 'c', rateLimits: unknownWeekly }])
        )
      ).resolves.toMatchObject({ id: 'a' })
      // ...and not after it, or once the account signed in again since the reading.
      await expect(pickFromB(staleSpentC(-1))).resolves.toMatchObject({ id: 'c' })
      c.lastAuthenticatedAt = NOW
      await expect(pickFromB(staleSpentC(2))).resolves.toMatchObject({ id: 'c' })

      // A later account known to have room beats an earlier unknown or stale one.
      const roomOnA = (updatedAt: number) =>
        indexAccountUsageObservations(null, [
          { accountId: 'a', rateLimits: sessionReading('a', 40, 2, updatedAt) }
        ])
      await expect(pickFromB(roomOnA(NOW))).resolves.toMatchObject({ id: 'a' })
      await expect(pickFromB(roomOnA(NOW - 10 * HOUR))).resolves.toMatchObject({ id: 'c' })

      const until = NOW + 4 * HOUR
      const room = indexAccountUsageObservations(null, [
        { accountId: 'c', rateLimits: sessionReading('c', 0, 2, NOW) }
      ])
      settings.accountFallbackCooldowns = { claude: { c: until } }
      await expect(pickFromB(room, { c: until })).resolves.toMatchObject({ id: 'c' })
      settings.accountFallbackCooldowns = undefined
      await expect(pickFromB(room, { c: until })).resolves.toMatchObject({ id: 'a' })
      settings.accountCooldowns = settings.accountFallbackCooldowns = { claude: { c: until } }
      expect([
        activeCooldownKeys(settings, 'claude', room, NOW),
        clearFallbackCooldownsAfterReadings(settings, 'claude', room, NOW)?.accountCooldowns
      ]).toEqual([[], { claude: {} }])
    }
  )
})

it('walks the displayed newest-first order when no account order was saved', async () => {
  await withClaudeAccounts(['a', 'b', 'c'], [], async ({ homeOf, transcriptPath, settings }) => {
    settings.claudeManagedAccounts = settings.claudeManagedAccounts.map((account, index) => ({
      ...account,
      updatedAt: NOW + index
    }))
    // The list shows c, b, a; starting on b the next account is a, not the next-added c.
    await expect(
      selectNextHostAccount({
        provider: 'claude',
        settings,
        observations: undefined,
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'b', home: homeOf('b') },
        affectedChats: [
          {
            record: agentSessionRecordFixture({
              sessionId: 'cut-chat',
              accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('b') }
            }),
            transcriptPath
          }
        ],
        now: NOW
      })
    ).resolves.toMatchObject({ id: 'a' })
  })
})

it('never picks a signed-out account, however old the sign-in verdict, until it signs in again', async () => {
  await withClaudeAccounts(
    ['a', 'b', 'c'],
    ['a', 'b', 'c'],
    async ({ homeOf, transcriptPath, settings }) => {
      const signedOutC: ProviderRateLimits = {
        provider: 'claude',
        updatedAt: NOW - 10 * HOUR,
        status: 'error',
        error: 'Sign in again to use this account.',
        session: null,
        weekly: null,
        usageMetadata: {
          failureKind: 'missing-credentials',
          attemptedAccount: { accountId: 'c', runtime: 'host', wslDistro: null }
        }
      }
      const signedInAt = (at: number) =>
        settings.claudeManagedAccounts.map((account) =>
          account.id === 'c' ? { ...account, lastAuthenticatedAt: at } : account
        )
      const pick = (accounts = signedInAt(NOW - 20 * HOUR), observed = signedOutC) =>
        selectNextHostAccount({
          provider: 'claude',
          settings: { ...settings, claudeManagedAccounts: accounts },
          observations: indexAccountUsageObservations(null, [
            { accountId: 'c', rateLimits: observed }
          ]),
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: [
            {
              record: agentSessionRecordFixture({
                sessionId: 'cut-signed-out',
                accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('b') }
              }),
              transcriptPath
            }
          ],
          now: NOW
        })

      await expect(pick()).resolves.toMatchObject({ id: 'a' })
      // Signing c in again after that verdict makes it eligible.
      await expect(pick(signedInAt(NOW - HOUR))).resolves.toMatchObject({ id: 'c' })

      // A later network error keeps the sign-out until c signs in again.
      const networkError: ProviderRateLimits = {
        ...signedOutC,
        updatedAt: NOW - HOUR,
        error: 'Claude usage is unavailable.',
        usageMetadata: {
          failureKind: 'network',
          attemptedAccount: signedOutC.usageMetadata?.attemptedAccount
        }
      }
      const kept = withSignOutVerdict(networkError, networkError, signedOutC)
      await expect(pick(undefined, kept)).resolves.toMatchObject({ id: 'a' })
      await expect(pick(signedInAt(NOW - 5 * HOUR), kept)).resolves.toMatchObject({ id: 'c' })

      // A login whose access and refresh tokens are both past their stored expiry can't renew.
      await writeFile(
        join(homeOf('a'), '.credentials.json'),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: 'fixture-only',
            expiresAt: 1,
            refreshToken: 'fixture-only',
            refreshTokenExpiresAt: 1
          }
        })
      )
      await expect(pick()).resolves.toBeUndefined()
      await writeFile(
        join(homeOf('a'), '.credentials.json'),
        JSON.stringify({
          claudeAiOauth: { refreshToken: 'fixture-only', refreshTokenExpiresAt: 1 }
        })
      )
      await expect(pick()).resolves.toBeUndefined()
    }
  )
})

it('renews the shared System default mark for a covered login', async () => {
  await withClaudeAccounts(
    ['covered', 'next'],
    ['covered', 'next'],
    async ({ systemHome, settings }) => {
      const renewedPick = resolveNextHostAccount({
        provider: 'claude',
        settings,
        observations: indexAccountUsageObservations(sessionReading(null, 12, 4), []),
        cooldowns: { 'v1:s:c.5h': NOW + HOUR, 'v1:m:next:c.5h': NOW + HOUR },
        launchEnv: {},
        activeAccount: { id: 'next', home: join(systemHome, '..', 'next') },
        affectedChats: [],
        skipHistoryCheck: true,
        recordsRenewed: true,
        now: NOW
      })
      const covered = { candidate: { id: 'covered' }, renewed: ['v1:s:c.5h'] }
      await expect(renewedPick).resolves.toMatchObject(covered)
    }
  )
})

it('never moves to an account whose sign-in was rejected, nor to one on the system default', async () => {
  const ids = ['a', 'b', 'covered', 'c']
  await withClaudeAccounts(ids, ids, async ({ homeOf, settings }) => {
    const pick = (rejected: string[]) =>
      selectNextHostAccount({
        provider: 'claude',
        settings,
        observations: undefined,
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'a', home: homeOf('a') },
        rejected: new Set(rejected),
        affectedChats: [],
        skipHistoryCheck: true,
        now: NOW
      })
    await expect(pick([])).resolves.toMatchObject({ id: 'b' })
    await expect(pick(['b'])).resolves.toMatchObject({ id: 'c' })
    await expect(pick(['b', 'c'])).resolves.toBeUndefined()
  })
})

it('passes over an account that would bill an API key, and asks no one while the setting is off', async () => {
  const ids = ['a', 'b', 'c']
  await withClaudeAccounts(ids, ids, async ({ homeOf, settings }) => {
    const terminal = { accountHome: { variable: 'CLAUDE_CONFIG_DIR' as const, path: homeOf('a') } }
    const pick = (automaticAccountSwitching: true | undefined, stopped = [terminal].slice(1)) =>
      selectNextHostAccount({
        provider: 'claude',
        settings: { ...settings, automaticAccountSwitching },
        observations: undefined,
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'a', home: homeOf('a') },
        rejected: new Set(),
        billsApiKey: async (home) => home === homeOf('b'),
        affectedChats: stopped,
        skipHistoryCheck: true,
        now: NOW
      })
    await expect(pick(true)).resolves.toMatchObject({ id: 'c' })
    await expect(pick(undefined)).resolves.toBeUndefined()
    await expect(pick(true, [terminal])).resolves.toBeUndefined()
  })
})

it('a host with no window reads the project settings of the chats it would move', async () => {
  const ids = ['a', 'b']
  await withClaudeAccounts(ids, ids, async ({ homeOf, settings, systemHome }) => {
    const folder = join(systemHome, '..', 'project')
    await mkdir(join(folder, '.claude'), { recursive: true })
    const local = (content: object) =>
      writeFile(join(folder, '.claude', 'settings.local.json'), JSON.stringify(content))
    const record = agentSessionRecordFixture({ sessionId: 'cut-chat' })
    const pick = (resolveWorkspacePath: () => Promise<string>, chat = record) =>
      selectNextHostAccount({
        provider: 'claude',
        settings: { ...settings, automaticAccountSwitching: true },
        observations: undefined,
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'a', home: homeOf('a') },
        rejected: new Set(),
        billsApiKey: (home, chats) =>
          claudeHomeBillsApiKey(home, settings, () =>
            claudeChatFolders(chats, resolveWorkspacePath)
          ),
        affectedChats: [{ record: chat }],
        skipHistoryCheck: true,
        now: NOW
      })
    await local({})
    await expect(pick(async () => folder)).resolves.toMatchObject({ id: 'b' })
    await local({ apiKeyHelper: 'print-key' })
    await expect(pick(async () => folder)).resolves.toBeUndefined()
    // The switch changes the account of every later chat, not only of the ones it moves.
    const profile = join(homeOf('b'), 'settings.json')
    const bedrock = (value: string) => JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: value } })
    await writeFile(profile, bedrock('1'))
    await local({ env: { CLAUDE_CODE_USE_BEDROCK: '0' } })
    await expect(pick(async () => folder)).resolves.toBeUndefined()
    await writeFile(profile, '{}')
    await expect(pick(async () => folder)).resolves.toMatchObject({ id: 'b' })
    await local({})
    await expect(pick(() => Promise.reject(new Error('gone')))).resolves.toBeUndefined()
    const elsewhere = { ...record, location: { ...record.location, wslDistro: 'Ubuntu' } }
    await expect(pick(async () => folder, elsewhere)).resolves.toBeUndefined()
  })
})

it('any settings source that bills on its own, or cannot be read, keeps an account out of a switch', async () => {
  const ids = ['a', 'b']
  await withClaudeAccounts(ids, ids, async ({ homeOf, settings, systemHome }) => {
    const root = join(systemHome, '..')
    const managed = join(root, 'managed')
    const checkout = join(root, 'checkout')
    const worktree = join(root, 'worktree')
    const gitDir = join(checkout, '.git', 'worktrees', 'w')
    for (const folder of [
      join(managed, 'managed-settings.d'),
      join(checkout, '.claude'),
      join(worktree, '.claude'),
      join(checkout, '.git', 'objects'),
      gitDir
    ]) {
      await mkdir(folder, { recursive: true })
    }
    await writeFile(join(worktree, '.git'), `gitdir: ${gitDir}\n`)
    await writeFile(join(checkout, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await writeFile(join(gitDir, 'commondir'), '../..\n')
    await writeFile(join(gitDir, 'gitdir'), `${join(worktree, '.git')}\n`)
    vi.stubEnv('CLAUDE_CODE_MANAGED_SETTINGS_PATH', managed)
    try {
      const bills = (claude = '') =>
        claudeHomeBillsApiKey(
          homeOf('b'),
          { ...settings, agentDefaultArgs: { ...settings.agentDefaultArgs, claude } },
          async () => [worktree]
        )
      const bedrock = { env: { CLAUDE_CODE_USE_BEDROCK: '1' } }
      // The file Claude may discard for a stronger policy hides nothing.
      const main = join(managed, 'managed-settings.json')
      await writeFile(main, '{"env":{"CLAUDE_CODE_USE_BEDROCK":"0"}}')
      await expect(bills()).resolves.toBe(false)
      // Orca drops a key declined in Claude only from the launch env, never from a file.
      await writeFile(
        claudeStateFile(homeOf('b'), root),
        JSON.stringify({
          oauthAccount: { emailAddress: 'b@example.test' },
          customApiKeyResponses: { rejected: ['fixture-declined-key-0001'.slice(-20)] }
        })
      )
      await expect(bills()).resolves.toBe(false)
      const shapes = [
        bedrock,
        { settings: bedrock },
        { Settings: bedrock },
        { apiKeyHelper: 'print-key' },
        { env: { ANTHROPIC_API_KEY: 'fixture-declined-key-0001' } },
        { policyHelper: { path: '/w/helper' } },
        { env: { ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer fixture-only' } }
      ].map((shape) => JSON.stringify(shape))
      for (const file of [
        join(managed, 'managed-settings.d', '10-billing.json'),
        join(homeOf('b'), 'remote-settings.json'),
        join(homeOf('b'), 'settings.json'),
        join(checkout, '.claude', 'settings.local.json'),
        join(worktree, '.claude', 'settings.json')
      ]) {
        for (const text of [...shapes, '{ broken']) {
          await writeFile(file, text)
          await expect(bills(), `${file} ${text}`).resolves.toBe(true)
        }
        await writeFile(file, '{"env":{"ANTHROPIC_CUSTOM_HEADERS":"X-Trace: 1"}}')
        await expect(bills(), file).resolves.toBe(false)
      }
      const named = join(root, 'team.json')
      await writeFile(named, '{}')
      await expect(bills(`--settings ${named}`)).resolves.toBe(false)
      await writeFile(named, JSON.stringify(bedrock))
      await expect(bills(`--settings ${named}`)).resolves.toBe(true)
      // Every chat would read its own file, the idle ones too.
      await writeFile(join(worktree, 'team.json'), '{}')
      await expect(bills('--settings ./team.json')).resolves.toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

it('a broken settings file keeps its key out of the log', async () => {
  await withClaudeAccounts(['b'], ['b'], async ({ homeOf, settings }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await writeFile(
        join(homeOf('b'), 'remote-settings.json'),
        '{"env":{"ANTHROPIC_API_KEY":fixtureOnlyKey}}'
      )
      await expect(claudeHomeBillsApiKey(homeOf('b'), settings)).resolves.toBe(true)
      expect(warn).toHaveBeenCalled()
      expect(inspect(warn.mock.calls)).not.toContain('fixtureOnly')
    } finally {
      warn.mockRestore()
    }
  })
})

it.skipIf(process.platform === 'win32')(
  'a named pipe in place of a settings file declines the account instead of hanging the switch',
  async () => {
    await withClaudeAccounts(['b'], ['b'], async ({ homeOf, settings }) => {
      const remote = join(homeOf('b'), 'remote-settings.json')
      const named = join(homeOf('b'), 'team.json')
      const claude = `--settings ${named}`
      const withArgs = { ...settings, agentDefaultArgs: { ...settings.agentDefaultArgs, claude } }
      const declines = async (file: string, launch = settings) => {
        // A writer that comes late frees a reader stuck on the pipe, so a failure ends the test.
        const writer = setTimeout(
          () => execFile('sh', ['-c', 'echo "{}" > "$1"', 'sh', file]),
          2_000
        )
        try {
          await expect(claudeHomeBillsApiKey(homeOf('b'), launch), file).resolves.toBe(true)
        } finally {
          clearTimeout(writer)
          await rm(file)
        }
      }
      execFileSync('mkfifo', [remote])
      await declines(remote)
      execFileSync('mkfifo', [named])
      await declines(named, withArgs)

      // The pipe takes the file's place right after its type was checked.
      await writeFile(remote, '{}')
      const { stat } = fsPromises
      let swapped = false
      const spy = vi.spyOn(fsPromises, 'stat').mockImplementation(async (path, options) => {
        const info = await stat(path, options)
        if (path === remote && !swapped) {
          swapped = true
          await rm(remote)
          execFileSync('mkfifo', [remote])
        }
        return info
      })
      try {
        await declines(remote)
        expect(swapped).toBe(true)
      } finally {
        spy.mockRestore()
      }
    })
  }
)

it('a Claude config file too large to be real is not loaded into memory', async () => {
  await withClaudeAccounts(['b'], ['b'], async ({ homeOf }) => {
    const home = homeOf('b')
    const text = '{"env":{"A":"1"}}'
    for (const [size, env] of [
      [1024, { A: '1' }],
      [64 * 1024 * 1024 + 1, undefined]
    ] as const) {
      for (const name of ['settings.json', '.claude.json']) {
        await writeFile(join(home, name), text.padEnd(size))
      }
      const settings = await readClaudeSettingsFile(join(home, 'settings.json'))
      expect(settings.env).toEqual(env ?? {})
      const config = await readClaudeGlobalConfig({ CLAUDE_CONFIG_DIR: home })
      expect(config?.env).toEqual(env)
    }
  })
})

it('a Windows --settings path with no drive names another file on another drive', () => {
  const fixed = (path: string) => isSameFileInEveryFolder(path, 'win32')
  expect(['C:\\w\\team.json', '\\\\host\\w\\team.json'].map(fixed)).toEqual([true, true])
  expect(['\\team.json', '/team.json', 'C:team.json', 'team.json'].map(fixed)).toEqual(
    Array(4).fill(false)
  )
})
