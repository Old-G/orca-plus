import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(async () => ({})),
  select: vi.fn(async () => ({})),
  success: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { success: mocks.success, error: vi.fn() } }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      settings: { activeRuntimeEnvironmentId: 'server-1' },
      fetchSettings: async () => {},
      recordFeatureInteraction: () => {}
    })
  }
}))

import {
  autoSwitchAccount,
  leaveRejectedSignIn,
  switchClaudeAccountTo
} from './use-claude-limit-guard'

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('window', { api: { claudeAccounts: { select: mocks.select } } })
})

const onLimit = (toAccountId: string | null) =>
  autoSwitchAccount(null, { fromAccountId: 'a', toAccountId }, 1)

it("a switch without the owner changes this machine's account, never the remote default host's", async () => {
  await switchClaudeAccountTo('b')
  expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(1)
  mocks.callRuntimeRpc.mockClear()

  for (const [to, leave] of [
    ['b', () => leaveRejectedSignIn(null, 'a', 'b', 1)],
    [null, () => leaveRejectedSignIn(null, 'a', null, 1)],
    ['b', () => onLimit('b')],
    [null, () => onLimit(null)]
  ] as const) {
    await leave()
    expect(mocks.select).toHaveBeenLastCalledWith(
      expect.objectContaining({ accountId: to, runtime: 'host', unlessPaused: true })
    )
  }
  expect(mocks.select).toHaveBeenCalledTimes(4)
  expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
})

it('says "switched" only once the switch went through', async () => {
  mocks.select.mockRejectedValueOnce(new Error('paused'))
  await onLimit('b')
  expect(mocks.success).not.toHaveBeenCalled()
  await onLimit('b')
  expect(mocks.success).toHaveBeenCalledTimes(1)
})
