import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { outgoingGateEffective } from './outgoing-gate-effective'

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
const gated = {
  hooks: {
    PreToolUse: [
      {
        matcher: '*',
        hooks: [{ type: 'command', command: '/bin/sh "/x/agent-hooks/outgoing-gate.sh"' }]
      }
    ]
  }
}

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
})
