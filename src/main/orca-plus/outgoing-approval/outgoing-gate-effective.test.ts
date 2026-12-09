import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { outgoingGateEffective, outgoingGatePlaces } from './outgoing-gate-effective'

const placesOf = (launch: Parameters<typeof outgoingGatePlaces>[0]) =>
  outgoingGatePlaces(launch, () => [])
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
writeFileSync(script, '#!/bin/sh\n')
const gatedWith = (matcher: string, path = script) => ({
  hooks: {
    PreToolUse: [{ matcher, hooks: [{ type: 'command', command: `/bin/sh "${path}"` }] }]
  }
})
const gated = gatedWith('*')

describe.skipIf(process.platform === 'win32')('outgoingGateEffective', () => {
  it('confirms the gate when every account has it and nothing turns hooks off', () => {
    const accounts = [file('settings.json', gated), file('settings.json', gated)]
    expect(outgoingGateEffective({ accounts, extra: [join(tmpdir(), 'none', 'x.json')] })).toBe(
      true
    )
  })

  it('keeps Auto when one account lacks the gate or there are no accounts', () => {
    expect(
      outgoingGateEffective({
        accounts: [file('settings.json', gated), file('settings.json', {})],
        extra: []
      })
    ).toBe(false)
    expect(outgoingGateEffective({ accounts: [], extra: [] })).toBe(false)
  })

  it('keeps Auto when an account, the project or the managed settings turn all hooks off', () => {
    const accounts = [file('settings.json', gated)]
    expect(
      outgoingGateEffective({
        accounts: [file('settings.json', { ...gated, disableAllHooks: true })],
        extra: []
      })
    ).toBe(false)
    expect(
      outgoingGateEffective({
        accounts,
        extra: [file('settings.local.json', { disableAllHooks: true })]
      })
    ).toBe(false)
  })

  it('keeps Auto when a settings file it must read is unreadable', () => {
    const accounts = [file('settings.json', gated)]
    expect(outgoingGateEffective({ accounts, extra: [file('settings.json', '{ not json')] })).toBe(
      false
    )
  })

  it('keeps Auto when the gate entry skips Bash or its script is gone (Codex 09.12)', () => {
    expect(
      outgoingGateEffective({
        accounts: [file('settings.json', gatedWith('Edit|Write'))],
        extra: []
      })
    ).toBe(false)
    expect(
      outgoingGateEffective({
        accounts: [file('settings.json', gatedWith('Bash|mcp__.*'))],
        extra: []
      })
    ).toBe(true)
    expect(
      outgoingGateEffective({
        accounts: [
          file('settings.json', gatedWith('*', join(tmpdir(), 'gone', 'outgoing-gate.sh')))
        ],
        extra: []
      })
    ).toBe(false)
  })

  it('keeps Auto under a managed-only hook policy unless the managed settings run the gate', () => {
    const accounts = [file('settings.json', gated)]
    expect(
      outgoingGateEffective({
        accounts,
        extra: [],
        managed: file('managed-settings.json', { allowManagedHooksOnly: true })
      })
    ).toBe(false)
    expect(
      outgoingGateEffective({
        accounts,
        extra: [],
        managed: file('managed-settings.json', { ...gated, allowManagedHooksOnly: true })
      })
    ).toBe(true)
    expect(
      outgoingGateEffective({
        accounts,
        extra: [],
        managed: join(tmpdir(), 'none', 'managed-settings.json')
      })
    ).toBe(true)
  })

  it('keeps Auto when inline --settings turn hooks off or anything is unconfirmed', () => {
    const accounts = [file('settings.json', gated)]
    expect(
      outgoingGateEffective({ accounts, extra: [], inline: [{ disableAllHooks: true }] })
    ).toBe(false)
    expect(
      outgoingGateEffective({ accounts, extra: [], unconfirmed: 'the chat folder is unknown' })
    ).toBe(false)
  })
})

describe('outgoingGatePlaces (Codex 09.12: the launch as configured)', () => {
  it('reads the project, a --settings file, extra account folders and the platform’s managed file', () => {
    const places = placesOf({
      projectDir: '/Users/me/acme',
      accountDirs: ['/Users/me/.claude-work', null],
      configuredArgs: ['--settings', 'conf/claude.json']
    })
    expect(places.unconfirmed).toBeNull()
    expect(places.accounts).toContain(join('/Users/me/.claude-work', 'settings.json'))
    expect(places.extra).toEqual([
      join('/Users/me/acme', '.claude', 'settings.json'),
      join('/Users/me/acme', '.claude', 'settings.local.json'),
      join('/Users/me/acme', 'conf', 'claude.json')
    ])
    expect(places.managed).toMatch(/managed-settings\.json$/)
  })

  it('takes inline --settings JSON and leaves the rest unconfirmed', () => {
    expect(
      placesOf({
        projectDir: '/a',
        configuredArgs: ['--settings={"disableAllHooks":true}']
      }).inline
    ).toEqual([{ disableAllHooks: true }])
    expect(placesOf({ projectDir: null }).unconfirmed).toBeTruthy()
    expect(
      placesOf({ projectDir: '/a', configuredArgs: ['--settings', '{bad'] }).unconfirmed
    ).toBeTruthy()
    expect(
      placesOf({
        projectDir: '/a',
        configuredArgs: ['--setting-sources', 'project,local']
      }).unconfirmed
    ).toBeTruthy()
    expect(
      placesOf({
        projectDir: '/a',
        configuredArgs: ['--setting-sources', 'user,project']
      }).unconfirmed
    ).toBeNull()
  })
})
