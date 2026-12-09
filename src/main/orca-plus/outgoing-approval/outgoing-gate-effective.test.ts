import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { outgoingGateEffective, outgoingGatePlaces } from './outgoing-gate-effective'
import { buildOutgoingGateScript } from './outgoing-gate-hook-script'

const NO_MANAGED = {
  file: join(tmpdir(), 'none', 'managed-settings.json'),
  dropIns: null,
  profiles: []
}
const placesOf = (launch: Parameters<typeof outgoingGatePlaces>[0]) =>
  outgoingGatePlaces(launch, () => [], NO_MANAGED)
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})
function file(name: string, content: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-gate-effective-'))
  dirs.push(dir)
  const path = join(dir, name)
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
  return path
}
// Why its own folder: the gate matcher knows the script by its agent-hooks path; kept for the whole file.
const script = join(
  mkdtempSync(join(tmpdir(), 'orca-gate-script-')),
  'agent-hooks',
  'outgoing-gate.sh'
)
mkdirSync(dirname(script), { recursive: true })
writeFileSync(script, buildOutgoingGateScript())
const gatedWith = (matcher: string, path = script) => ({
  hooks: {
    PreToolUse: [
      {
        matcher,
        hooks: [
          {
            type: 'command',
            command: `/bin/sh "${path}"`,
            timeout: 7 * 24 * 60 * 60
          }
        ]
      }
    ]
  }
})
const gated = gatedWith('*')
/** Managed sources: the main file's content and drop-ins by name; a profile path when given. */
function managedOf(main: unknown, dropIns: Record<string, unknown> = {}, profile?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-gate-managed-'))
  dirs.push(dir)
  if (main !== undefined) {
    writeFileSync(join(dir, 'managed-settings.json'), JSON.stringify(main))
  }
  mkdirSync(join(dir, 'managed-settings.d'))
  for (const [name, content] of Object.entries(dropIns)) {
    writeFileSync(join(dir, 'managed-settings.d', name), JSON.stringify(content))
  }
  return {
    file: join(dir, 'managed-settings.json'),
    dropIns: join(dir, 'managed-settings.d'),
    profiles: profile ? [profile] : []
  }
}

describe.skipIf(process.platform === 'win32')('outgoingGateEffective', () => {
  it('confirms the gate when every account has it and nothing turns hooks off', async () => {
    const accounts = [file('settings.json', gated), file('settings.json', gated)]
    expect(
      await outgoingGateEffective({
        accounts,
        extra: [join(tmpdir(), 'none', 'x.json')]
      })
    ).toBe(true)
  })

  it('keeps Auto when one account lacks the gate or there are no accounts', async () => {
    expect(
      await outgoingGateEffective({
        accounts: [file('settings.json', gated), file('settings.json', {})],
        extra: []
      })
    ).toBe(false)
    expect(await outgoingGateEffective({ accounts: [], extra: [] })).toBe(false)
  })

  it('keeps Auto when an account, the project or the managed settings turn all hooks off', async () => {
    const accounts = [file('settings.json', gated)]
    expect(
      await outgoingGateEffective({
        accounts: [file('settings.json', { ...gated, disableAllHooks: true })],
        extra: []
      })
    ).toBe(false)
    expect(
      await outgoingGateEffective({
        accounts,
        extra: [file('settings.local.json', { disableAllHooks: true })]
      })
    ).toBe(false)
  })

  it('keeps Auto when a settings file it must read is unreadable', async () => {
    const accounts = [file('settings.json', gated)]
    expect(
      await outgoingGateEffective({
        accounts,
        extra: [file('settings.json', '{ not json')]
      })
    ).toBe(false)
  })

  it('keeps Auto when the gate entry skips Bash or its script is gone (Codex 09.12)', async () => {
    expect(
      await outgoingGateEffective({
        accounts: [file('settings.json', gatedWith('Edit|Write'))],
        extra: []
      })
    ).toBe(false)
    expect(
      await outgoingGateEffective({
        accounts: [file('settings.json', gatedWith('Bash|mcp__.*'))],
        extra: []
      })
    ).toBe(true)
    expect(
      await outgoingGateEffective({
        accounts: [
          file('settings.json', gatedWith('*', join(tmpdir(), 'gone', 'outgoing-gate.sh')))
        ],
        extra: []
      })
    ).toBe(false)
  })

  it('keeps Auto under a managed-only hook policy, even one that runs the gate (Codex r1 09.12)', async () => {
    const accounts = [file('settings.json', gated)]
    expect(
      await outgoingGateEffective({
        accounts,
        extra: [],
        managed: managedOf({ allowManagedHooksOnly: true })
      })
    ).toBe(false)
    expect(
      await outgoingGateEffective({
        accounts,
        extra: [],
        managed: managedOf({ ...gated, allowManagedHooksOnly: true })
      })
    ).toBe(false)
    expect(
      await outgoingGateEffective({
        accounts,
        extra: [],
        managed: NO_MANAGED
      })
    ).toBe(true)
  })

  it('reads the managed drop-in folder and a device profile (ship review 09.12)', async () => {
    const accounts = [file('settings.json', gated)]
    const effective = (managed: ReturnType<typeof managedOf>) =>
      outgoingGateEffective({ accounts, extra: [], managed })
    expect(
      await effective(managedOf(undefined, { '10-org.json': { disableAllHooks: true } }))
    ).toBe(false)
    expect(await effective(managedOf({}, { '10-org.json': { allowManagedHooksOnly: true } }))).toBe(
      false
    )
    expect(
      await effective(
        managedOf(undefined, {
          '10-org.json': { ...gated, allowManagedHooksOnly: true }
        })
      )
    ).toBe(false)
    expect(await effective(managedOf({}, { '10-org.json': {} }))).toBe(true)
    // Codex r1 09.12: Claude skips dot-files in the drop-in folder, so they change nothing here either.
    expect(await effective(managedOf({}, { '.10-org.json': { disableAllHooks: true } }))).toBe(true)
    // Codex r2 09.12: a folder named *.json there is not a settings file to Claude either.
    const withFolder = managedOf({})
    mkdirSync(join(withFolder.dropIns, '20-folder.json'))
    expect(await effective(withFolder)).toBe(true)
    expect(
      await effective(managedOf({}, {}, file('com.anthropic.claudecode.plist', 'bplist')))
    ).toBe(false)
  })

  it('credits no managed gate: a server policy may replace the local one (Codex r1 09.12)', async () => {
    expect(
      await outgoingGateEffective({
        accounts: [file('settings.json', {})],
        extra: [],
        managed: managedOf(gated)
      })
    ).toBe(false)
    expect(
      await outgoingGateEffective({
        accounts: [file('settings.json', gated)],
        extra: [],
        managed: NO_MANAGED,
        managedOnly: true
      })
    ).toBe(false)
  })

  it('reads the server-managed policy cached beside each account (Codex r1 09.12)', async () => {
    const account = (policy?: unknown) => {
      const path = file('settings.json', gated)
      if (policy !== undefined) {
        writeFileSync(
          join(dirname(path), 'remote-settings.json'),
          typeof policy === 'string' ? policy : JSON.stringify(policy)
        )
      }
      return outgoingGateEffective({ accounts: [path], extra: [] })
    }
    expect(await account()).toBe(true)
    expect(await account({ disableDirectMcpSkills: true })).toBe(true)
    expect(await account({ allowManagedHooksOnly: true })).toBe(false)
    expect(await account({ disableAllHooks: true })).toBe(false)
    expect(await account('{ not json')).toBe(false)
  })

  it('keeps Auto when inline --settings turn hooks off or anything is unconfirmed', async () => {
    const accounts = [file('settings.json', gated)]
    expect(
      await outgoingGateEffective({
        accounts,
        extra: [],
        inline: [{ disableAllHooks: true }]
      })
    ).toBe(false)
    expect(
      await outgoingGateEffective({
        accounts,
        extra: [],
        unconfirmed: 'the chat folder is unknown'
      })
    ).toBe(false)
  })
})

describe('outgoingGatePlaces (Codex 09.12: the launch as configured)', () => {
  // Why under tmpdir: an absolute, platform-native root (a drive letter on Windows).
  const root = join(tmpdir(), 'orca-gate-places')
  const project = join(root, 'acme')

  it('reads the project, a --settings file, extra account folders and the platform’s managed file', async () => {
    const places = outgoingGatePlaces(
      {
        projectDir: project,
        accountDirs: [join(root, '.claude-work'), null],
        configuredArgs: ['--settings', join('conf', 'claude.json')]
      },
      () => []
    )
    expect(places.unconfirmed).toBeNull()
    expect(places.accounts).toContain(join(root, '.claude-work', 'settings.json'))
    expect(places.extra).toEqual([
      join(project, '.claude', 'settings.json'),
      join(project, '.claude', 'settings.local.json'),
      join(project, 'conf', 'claude.json')
    ])
    expect(places.managed?.file).toMatch(/managed-settings\.json$/)
  })

  it('takes inline --settings JSON and leaves the rest unconfirmed', async () => {
    expect(
      placesOf({
        projectDir: project,
        configuredArgs: ['--settings={"disableAllHooks":true}']
      }).inline
    ).toEqual([{ disableAllHooks: true }])
    expect(placesOf({ projectDir: null }).unconfirmed).toBeTruthy()
    expect(
      placesOf({ projectDir: project, configuredArgs: ['--settings', '{bad'] }).unconfirmed
    ).toBeTruthy()
    expect(
      placesOf({ projectDir: project, configuredArgs: ['--settings'] }).unconfirmed
    ).toBeTruthy()
    // Codex r1 09.12: an unexpanded `~` reaches Claude as typed; where it reads that is not ours to guess.
    expect(
      placesOf({
        projectDir: project,
        configuredArgs: ['--settings', '~/claude.json']
      }).unconfirmed
    ).toBeTruthy()
  })
  it('reads the command’s arguments and only the last --settings, as Claude does (Codex r3 09.12)', async () => {
    const places = placesOf({
      projectDir: project,
      prefixArgs: ['--settings', join(root, 'cmd.json')],
      configuredArgs: ['--settings={"model":"opus"}']
    })
    expect(places.unconfirmed).toBeNull()
    // Codex r4 09.12: a `--` may be an option value the SDK keeps attached, so the flags after it are unknown.
    expect(
      placesOf({ projectDir: project, configuredArgs: ['--x', '--', '--settings', 'off.json'] })
        .unconfirmed
    ).toBeTruthy()
    expect(places.extra).not.toContain(join(root, 'cmd.json'))
    expect(places.inline).toEqual([{ model: 'opus' }])
    const commandOnly = placesOf({
      projectDir: project,
      prefixArgs: ['--settings', join(root, 'cmd.json')]
    })
    expect(commandOnly.extra).toContain(join(root, 'cmd.json'))
    expect(placesOf({ projectDir: project, prefixArgs: null }).unconfirmed).toBeTruthy()
    // Codex 09.12: a wrapper (npx, env, a script) may launch Claude with hooks off — not checkable.
    for (const program of ['npx', 'env', '/usr/local/bin/my-claude', 'claude-wrapper.sh']) {
      expect(placesOf({ projectDir: project, program, prefixArgs: [] }).unconfirmed).toBeTruthy()
    }
    for (const program of [
      'claude',
      '/opt/homebrew/bin/claude',
      'C:\\bin\\claude.exe',
      'claude.cmd'
    ]) {
      expect(placesOf({ projectDir: project, program, prefixArgs: [] }).unconfirmed).toBeNull()
    }
    // A missing last operand still leaves the launch unconfirmed.
    expect(
      placesOf({
        projectDir: project,
        prefixArgs: ['--settings', join(root, 'cmd.json')],
        configuredArgs: ['--settings']
      }).unconfirmed
    ).toBeTruthy()
  })

  it('leaves a launch that runs no hooks unconfirmed: --bare, CLAUDE_CODE_SIMPLE', async () => {
    expect(placesOf({ projectDir: project, prefixArgs: ['--bare'] }).unconfirmed).toBeTruthy()
    expect(
      placesOf({ projectDir: project, env: { CLAUDE_CODE_SIMPLE: '1' } }).unconfirmed
    ).toBeTruthy()
    expect(
      placesOf({ projectDir: project, env: { CLAUDE_CODE_SIMPLE: '0' } }).unconfirmed
    ).toBeNull()
  })

  it('marks a launch that keeps only managed hooks: --safe-mode, CLAUDE_CODE_SAFE_MODE, no user source', async () => {
    const only = (launch: Partial<Parameters<typeof outgoingGatePlaces>[0]>) =>
      placesOf({ projectDir: project, ...launch }).managedOnly
    expect(only({})).toBe(false)
    expect(only({ configuredArgs: ['--safe-mode'] })).toBe(true)
    expect(only({ env: { CLAUDE_CODE_SAFE_MODE: 'true' } })).toBe(true)
    expect(only({ configuredArgs: ['--setting-sources', 'project,local'] })).toBe(true)
    expect(only({ configuredArgs: ['--setting-sources=user,project'] })).toBe(false)
    // Codex r2 09.12: Claude keeps the last list, and the launcher appends its own with user.
    expect(
      only({
        prefixArgs: ['--setting-sources', 'project'],
        configuredArgs: ['--setting-sources=user,project,local']
      })
    ).toBe(false)
  })
})
