// Custom build (agent-focus): which existing path shows the chat.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const store = {
    unifiedTabsByWorktree: {} as Record<string, unknown[]>,
    getKnownWorktreeById: vi.fn(() => ({ id: 'wt-acme' })),
    focusGroup: vi.fn(),
    activateTab: vi.fn(),
    setActiveTabType: vi.fn()
  }
  return {
    store,
    openChatInShownHq: vi.fn(() => false),
    revealWorkspaceSurface: vi.fn(),
    revealStructuredSession: vi.fn(),
    refresh: vi.fn(async () => undefined)
  }
})

vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.store } }))
vi.mock('./hq-chat-open', () => ({ openChatInShownHq: mocks.openChatInShownHq }))
vi.mock('./hq-history-open', () => ({ refreshHqHistoryChatTabs: mocks.refresh }))
vi.mock('@/lib/workspace/activation/workspace-surface-reveal', () => ({
  revealWorkspaceSurface: mocks.revealWorkspaceSurface
}))
vi.mock('@/lib/agent-session/open/structured-session-restore', () => ({
  revealStructuredSession: mocks.revealStructuredSession
}))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetForOwnerEnvironment: () => ({ kind: 'local' })
}))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  runtimeEnvironmentIdOrLocalUnlessTwin: () => null
}))

import { focusAgentChat } from './agent-chat-focus-live'

const target = { worktreeId: 'wt-acme', sessionId: 'sess-1' }
const chatTab = { id: 'tab-1', groupId: 'g-1', contentType: 'agent-session', entityId: 'sess-1' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.store.unifiedTabsByWorktree = { 'wt-acme': [chatTab] }
  mocks.store.getKnownWorktreeById.mockReturnValue({ id: 'wt-acme' })
  mocks.openChatInShownHq.mockReturnValue(false)
})

describe('focusAgentChat', () => {
  it('shows an open chat in HQ while HQ chats is in front', async () => {
    mocks.openChatInShownHq.mockReturnValue(true)
    expect(await focusAgentChat(target)).toEqual({
      ok: true,
      where: 'hq',
      tabId: 'tab-1',
      reopened: false
    })
    expect(mocks.revealWorkspaceSurface).not.toHaveBeenCalled()
  })

  it('otherwise activates the workspace and the chat tab', async () => {
    expect(await focusAgentChat(target)).toEqual({
      ok: true,
      where: 'workspace',
      tabId: 'tab-1',
      reopened: false
    })
    expect(mocks.revealWorkspaceSurface).toHaveBeenCalledWith(mocks.store, 'wt-acme')
    expect(mocks.store.focusGroup).toHaveBeenCalledWith('wt-acme', 'g-1')
    expect(mocks.store.activateTab).toHaveBeenCalledWith('tab-1')
    expect(mocks.store.setActiveTabType).toHaveBeenCalledWith('agent-session', 'wt-acme')
  })

  it('brings a closed chat back from its record, then shows it', async () => {
    mocks.store.unifiedTabsByWorktree = { 'wt-acme': [] }
    mocks.revealStructuredSession.mockImplementation(async () => {
      mocks.store.unifiedTabsByWorktree = { 'wt-acme': [chatTab] }
      return { sessionId: 'sess-1', worktreeId: 'wt-acme', agent: 'codex' }
    })
    expect(await focusAgentChat(target)).toEqual({
      ok: true,
      where: 'workspace',
      tabId: 'tab-1',
      reopened: true
    })
    expect(mocks.refresh).toHaveBeenCalled()
  })

  it('says why a closed chat cannot come back, and shows nothing', async () => {
    mocks.store.unifiedTabsByWorktree = { 'wt-acme': [] }
    mocks.revealStructuredSession.mockResolvedValue('gone')
    expect(await focusAgentChat(target)).toEqual({ ok: false, failure: 'gone' })
    expect(mocks.revealWorkspaceSurface).not.toHaveBeenCalled()
  })

  it('fails when the tab never appears after the chat came back', async () => {
    mocks.store.unifiedTabsByWorktree = { 'wt-acme': [] }
    mocks.revealStructuredSession.mockResolvedValue({ sessionId: 'sess-1', worktreeId: 'wt-acme' })
    expect(await focusAgentChat(target)).toEqual({ ok: false, failure: 'unavailable' })
  })

  it('fails for a workspace this window does not list', async () => {
    mocks.store.unifiedTabsByWorktree = {}
    mocks.store.getKnownWorktreeById.mockReturnValue(undefined as never)
    expect(await focusAgentChat(target)).toEqual({ ok: false, failure: 'unavailable' })
    expect(mocks.revealStructuredSession).not.toHaveBeenCalled()
  })
})
