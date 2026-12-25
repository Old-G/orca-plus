// Custom build (hq-intake-light): a marked chat starts light only while the switch is on, wholly or not at all.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { createClaudeStructuredLaunchResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import { structuredAgentSettingGates } from '../../../runtime/agent-session/launch/structured-agent-setting-gates'
import {
  bindChatRoleLookup,
  bindIntakeChatLookup
} from '../../../orca-plus/chat-roles/chat-role-env'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

const LIGHT_TOOLS = ['Workflow', 'ReportFindings', 'ListAgents', 'AskUserQuestion', 'Agent']
const LIGHT_SETTINGS = {
  env: { CLAUDE_CODE_ARTIFACT: '0' },
  enabledPlugins: { 'pr-review-toolkit@claude-plugins-official': false }
}

afterEach(() => {
  bindChatRoleLookup(null)
  bindIntakeChatLookup(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function launch(input: {
  start?: 'full' | 'light'
  marked?: boolean
  denied?: () => Promise<readonly string[]>
  prefixArgs?: string[]
  configuredProgram?: string
  launchArgs?: string[]
}) {
  bindIntakeChatLookup((id) => id === 's1' && (input.marked ?? true))
  const { intakeLight } = structuredAgentSettingGates(
    () => ({ hqIntakeStart: input.start }) as never
  )
  const identity = { sessionId: 's1' } as Parameters<
    ReturnType<typeof createClaudeStructuredLaunchResolver>
  >[0]['identity']
  const { options } = await createClaudeStructuredLaunchResolver({
    store: {
      getRecord: () =>
        agentSessionRecordFixture({
          sessionId: 's1',
          provider: 'claude',
          location: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            wslDistro: null,
            workspaceId: 'workspace-1',
            workspaceKind: 'folder'
          },
          accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/work/.claude' },
          providerHandleChain: []
        }),
      pinLaunchDirectory: vi.fn()
    },
    resolveWorkspacePath: async (id) => `/repos/${id}`,
    resolveCommand: () => ({
      command: '/usr/local/bin/claude',
      prefixArgs: input.prefixArgs ?? [],
      ...(input.configuredProgram ? { configuredProgram: input.configuredProgram } : {})
    }),
    resolveAuthPolicy: () => ({ account: 'system' }),
    hasTranscript: async () => true,
    resolveLaunchArgs: () => input.launchArgs ?? [],
    resolveDeniedTools: input.denied ?? (async () => ['mcp__acme_crm']),
    ...(intakeLight ? { intakeLight } : {})
  })({ identity })
  return { tools: options.disallowedTools, settings: options.settings }
}

describe('claude launch — light start of an incoming chat (custom build)', () => {
  it('adds the light list to what the room hides, only for a marked chat with the switch on', async () => {
    expect(await launch({ start: 'light' })).toEqual({
      tools: ['mcp__acme_crm', ...LIGHT_TOOLS],
      settings: LIGHT_SETTINGS
    })
    const full = { tools: ['mcp__acme_crm'], settings: undefined }
    expect(await launch({ start: 'light', marked: false })).toEqual(full)
    expect(await launch({ start: 'full' })).toEqual(full)
    expect(await launch({})).toEqual(full)
  })

  it('starts full and says so when the hidden tools are not read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const full = { tools: undefined, settings: undefined }
    expect(
      await launch({ start: 'light', denied: () => Promise.reject(new Error('unreadable')) })
    ).toEqual(full)
    expect(warn).toHaveBeenCalledTimes(1)
    vi.useFakeTimers()
    const slow = launch({ start: 'light', denied: () => new Promise(() => {}) })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await slow).toEqual(full)
    expect(warn).toHaveBeenCalledTimes(2)
    expect(String(warn.mock.calls[1]?.[0])).toContain('s1 starts full')
  })

  it('starts full when the Claude command or its arguments carry their own settings file', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const full = { tools: ['mcp__acme_crm'], settings: undefined }
    for (const own of [
      { configuredProgram: 'acme-claude' },
      { prefixArgs: ['--settings', '/etc/acme/rules.json'] },
      { prefixArgs: ['--settings=/etc/acme/rules.json'] },
      { launchArgs: ['--settings', '/etc/acme/rules.json'] }
    ]) {
      expect(await launch({ start: 'light', ...own })).toEqual(full)
    }
    expect(warn).toHaveBeenCalledTimes(4)
  })

  it('starts full when the mark cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { intakeLight } = structuredAgentSettingGates(() => ({ hqIntakeStart: 'light' }) as never)
    bindIntakeChatLookup(() => {
      throw new Error('pulse closed')
    })
    expect(intakeLight?.('s1')).toBe(false)
  })
})
