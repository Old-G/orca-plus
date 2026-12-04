import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  supports: vi.fn()
}))

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('../../workspace/ownership/worktree-runtime-owner', () => ({
  runtimeEnvironmentIdOrLocalUnlessTwin: () => 'env-1'
}))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetForOwnerEnvironment: () => ({ kind: 'environment', environmentId: 'env-1' })
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: mocks.supports
}))
vi.mock('@/runtime/local-structured-session-tabs-sync/inventory-refresh', () => ({
  refreshLocalStructuredSessionWorktreeTabs: vi.fn()
}))

import {
  STRUCTURED_AGENT_SESSION_REVEAL_BACKGROUND_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { revealStructuredSession } from './structured-session-restore'

describe('revealStructuredSession on a paired host (Codex 03.12)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.rpc.mockResolvedValue({ ok: true, sessionId: 's1', workspaceId: 'wt', agent: 'claude' })
  })

  it('asks a host that says it can for a background reveal', async () => {
    mocks.supports.mockResolvedValue(true)
    await revealStructuredSession({ worktreeId: 'wt', sessionId: 's1', activate: false })
    expect(mocks.supports).toHaveBeenCalledWith(
      'env-1',
      STRUCTURED_AGENT_SESSION_REVEAL_BACKGROUND_RUNTIME_CAPABILITY,
      expect.any(Number),
      undefined
    )
    expect(mocks.rpc.mock.calls[0]?.[2]).toEqual({ sessionId: 's1', activate: false })
  })

  it('leaves the chat closed on an older host, whose bare reveal would select it (Codex 04.12)', async () => {
    mocks.supports.mockImplementation(
      async (_env: string, capability: string) =>
        capability === STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY
    )
    await expect(
      revealStructuredSession({ worktreeId: 'wt', sessionId: 's1', activate: false })
    ).resolves.toBe('background-unsupported')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('does not probe for a reveal the owner asked to see', async () => {
    mocks.supports.mockResolvedValue(true)
    await revealStructuredSession({ worktreeId: 'wt', sessionId: 's1' })
    expect(mocks.supports).toHaveBeenCalledTimes(1)
    expect(mocks.rpc.mock.calls[0]?.[2]).toEqual({ sessionId: 's1' })
  })
})
