import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OUTGOING_GATE_TIMEOUT_SECONDS } from './outgoing-gate-coverage'
import {
  installOutgoingGateHook,
  OUTGOING_GATE_MATCHER,
  outgoingGateHookPresent,
  removeOutgoingGateHook,
  withOutgoingGateHook,
  withOutgoingSentHook
} from './outgoing-gate-hook-install'
import { OUTGOING_SENT_MATCHER } from './outgoing-sent-hook-script'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const userHooks = {
  model: 'opus',
  hooks: {
    PreToolUse: [
      {
        matcher: 'Bash',
        hooks: [{ type: 'command' as const, command: 'rtk hook claude' }]
      },
      {
        matcher: '*',
        hooks: [
          {
            type: 'command' as const,
            command: '/bin/sh "$HOME/.orca/agent-hooks/claude-hook.sh"',
            timeout: 10
          }
        ]
      }
    ],
    Stop: [{ hooks: [{ type: 'command' as const, command: 'strata-context-gate' }] }]
  }
}

describe('withOutgoingGateHook', () => {
  it('adds one gate entry and leaves every other hook alone', () => {
    const next = withOutgoingGateHook(userHooks, '/h/.orca/agent-hooks/outgoing-gate.sh')
    expect(next.model).toBe('opus')
    expect(next.hooks?.Stop).toEqual(userHooks.hooks.Stop)
    expect(next.hooks?.PreToolUse).toEqual([
      ...userHooks.hooks.PreToolUse,
      {
        matcher: OUTGOING_GATE_MATCHER,
        hooks: [
          {
            type: 'command',
            command: '/bin/sh "/h/.orca/agent-hooks/outgoing-gate.sh"',
            timeout: OUTGOING_GATE_TIMEOUT_SECONDS
          }
        ]
      }
    ])
  })

  it('replaces older gate entries instead of stacking them', () => {
    const once = withOutgoingGateHook(userHooks, '/old/.orca/agent-hooks/outgoing-gate.sh')
    const twice = withOutgoingGateHook(once, '/h/.orca/agent-hooks/outgoing-gate.sh')
    const gates = (twice.hooks?.PreToolUse ?? []).filter((d) => d.matcher === OUTGOING_GATE_MATCHER)
    expect(gates).toHaveLength(1)
    expect(gates[0].hooks?.[0].command).toContain('/h/.orca')
  })
})

describe('withOutgoingSentHook', () => {
  it('keeps one recorder entry in PostToolUse beside the user’s own', () => {
    const own = {
      hooks: {
        PostToolUse: [
          {
            matcher: 'Edit',
            hooks: [{ type: 'command' as const, command: 'fmt' }]
          }
        ]
      }
    }
    const once = withOutgoingSentHook(own, '/old/.orca/agent-hooks/outgoing-sent.sh')
    const twice = withOutgoingSentHook(once, '/h/.orca/agent-hooks/outgoing-sent.sh')
    expect(twice.hooks?.PostToolUse).toHaveLength(2)
    expect(twice.hooks?.PostToolUse?.[0]).toEqual(own.hooks.PostToolUse[0])
    expect(twice.hooks?.PostToolUse?.[1].hooks?.[0].command).toContain('/h/.orca')
  })
})

describe.skipIf(process.platform === 'win32')('installOutgoingGateHook', () => {
  function tempSettings(content: string): {
    config: string
    script: string
    sent: string
  } {
    const dir = mkdtempSync(join(tmpdir(), 'orca-gate-install-'))
    dirs.push(dir)
    const config = join(dir, 'settings.json')
    writeFileSync(config, content)
    return {
      config,
      script: join(dir, 'agent-hooks', 'outgoing-gate.sh'),
      sent: join(dir, 'agent-hooks', 'outgoing-sent.sh')
    }
  }

  it('writes the scripts and the entries, and removes the entries again', () => {
    const { config, script, sent } = tempSettings(JSON.stringify(userHooks))
    expect(installOutgoingGateHook(config, script, sent)).toBe(true)
    expect(readFileSync(script, 'utf8')).toContain('/outgoing-gate/$1')
    expect(readFileSync(sent, 'utf8')).toContain('/outgoing-gate/sent')
    const installed = JSON.parse(readFileSync(config, 'utf8'))
    expect(installed.hooks.PreToolUse).toHaveLength(3)
    expect(installed.hooks.PostToolUse).toEqual([
      {
        matcher: OUTGOING_SENT_MATCHER,
        hooks: [{ type: 'command', command: `/bin/sh "${sent}"`, timeout: 10 }]
      }
    ])
    removeOutgoingGateHook(config)
    expect(JSON.parse(readFileSync(config, 'utf8')).hooks).toEqual(userHooks.hooks)
  })

  it('counts the gate as present only while Claude runs hooks at all', async () => {
    const { config, script, sent } = tempSettings(JSON.stringify(userHooks))
    installOutgoingGateHook(config, script, sent)
    expect(await outgoingGateHookPresent(config)).toBe(true)
    const installed = JSON.parse(readFileSync(config, 'utf8'))
    writeFileSync(config, JSON.stringify({ ...installed, disableAllHooks: true }))
    expect(await outgoingGateHookPresent(config)).toBe(false)
  })

  it('counts the gate only with its script on disk and for Bash (Codex 09.12)', async () => {
    const { config, script, sent } = tempSettings(JSON.stringify(userHooks))
    installOutgoingGateHook(config, script, sent)
    expect(await outgoingGateHookPresent(config, async () => false)).toBe(false)
    const installed = JSON.parse(readFileSync(config, 'utf8'))
    for (const entry of installed.hooks.PreToolUse) {
      entry.matcher = 'Edit'
    }
    writeFileSync(config, JSON.stringify(installed))
    expect(await outgoingGateHookPresent(config)).toBe(false)
  })

  it('counts the gate only when it takes Bash and connector calls alike (ship review 09.12)', async () => {
    const { config, script, sent } = tempSettings('{}')
    installOutgoingGateHook(config, script, sent)
    const installed = JSON.parse(readFileSync(config, 'utf8'))
    const gate = installed.hooks.PreToolUse.at(-1)
    const withMatchers = (...matchers: string[]) => {
      writeFileSync(
        config,
        JSON.stringify({
          ...installed,
          hooks: {
            ...installed.hooks,
            PreToolUse: matchers.map((matcher) => ({ ...gate, matcher }))
          }
        })
      )
      return outgoingGateHookPresent(config)
    }
    expect(await withMatchers('Bash')).toBe(false)
    expect(await withMatchers('mcp__.*')).toBe(false)
    expect(await withMatchers('Bash', 'mcp__.*')).toBe(true)
    expect(await withMatchers('*')).toBe(true)
    expect(await withMatchers('mcp__.*|Bash')).toBe(true)
    // Codex r1 09.12: naming a few connector tools leaves the others (a Gmail send) ungated.
    expect(
      await withMatchers(
        'Bash|mcp__claude_ai_Slack__slack_send_message|mcp__clickup__clickup_create_task_comment|mcp__any__tool'
      )
    ).toBe(false)
    expect(await withMatchers('Bash|mcp__(?!x).*')).toBe(false)
    expect(await withMatchers('(Bash|mcp__.*)')).toBe(false)
  })

  it('counts only a gate that blocks: not async, not cut short, running this build’s script', async () => {
    const { config, script, sent } = tempSettings('{}')
    installOutgoingGateHook(config, script, sent)
    const installed = JSON.parse(readFileSync(config, 'utf8'))
    const gate = installed.hooks.PreToolUse.at(-1)
    const withHook = (extra: Record<string, unknown>) => {
      const hook = { ...gate.hooks[0], ...extra }
      writeFileSync(
        config,
        JSON.stringify({
          ...installed,
          hooks: { PreToolUse: [{ ...gate, hooks: [hook] }] }
        })
      )
      return outgoingGateHookPresent(config)
    }
    expect(await withHook({})).toBe(true)
    expect(await withHook({ async: true })).toBe(false)
    // Codex r4 09.12: failing closed only makes the gate stricter.
    expect(await withHook({ onFailure: 'block' })).toBe(true)
    expect(await withHook({ onFailure: 'allow' })).toBe(false)
    expect(await withHook({ asyncRewake: true })).toBe(false)
    expect(await withHook({ timeout: 30 })).toBe(false)
    expect(await withHook({ type: 'prompt' })).toBe(false)
    // Codex r1 09.12: a filter or argv form may skip the gate; no timeout means Claude's ten minutes.
    expect(await withHook({ if: 'Bash(git *)' })).toBe(false)
    expect(await withHook({ args: [] })).toBe(false)
    expect(await withHook({ timeout: undefined })).toBe(false)
    expect(await withHook({ type: undefined })).toBe(false)
    writeFileSync(script, '#!/bin/sh\nexit 0\n')
    expect(await withHook({})).toBe(false)
  })

  it('counts no gate in a settings path that is not a regular file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-gate-install-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'settings.json'))
    expect(await outgoingGateHookPresent(join(dir, 'settings.json'))).toBe(false)
  })

  it('does not overwrite an unreadable settings file', () => {
    const { config, script, sent } = tempSettings('{ not json')
    expect(installOutgoingGateHook(config, script, sent)).toBe(false)
    expect(readFileSync(config, 'utf8')).toBe('{ not json')
  })
})
