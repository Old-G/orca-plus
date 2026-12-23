// Custom build (T6 router v3, owner 03.12): a chat the owner did not open by hand appears in the list
// but never takes his selection, open chat or list scroll.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  agentLaunchPresentation,
  launchedByAgentChat,
  worktreeCreateActivation
} from '../../../../../shared/agent-launch/agent-launch-presentation'
import { hqPlusRevealOnMount } from '../hq-plus/hq-plus-row-reveal'

const mocks = vi.hoisted(() => ({
  targets: [] as Record<string, unknown>[],
  launch: vi.fn((): unknown => ({
    surface: { kind: 'host-published' },
    promptDeliveryResult: Promise.resolve({ delivered: true })
  })),
  setTabCustomLabel: vi.fn(),
  setActiveWorktree: vi.fn(),
  openShown: vi.fn(() => true),
  openHqChat: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() },
  rpc: vi.fn(async (): Promise<unknown> => ({ ok: false })),
  refreshTabs: vi.fn(async () => undefined),
  tabs: {} as Record<string, { id: string; contentType?: string; entityId?: string }[]>
}))

vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, values?: Record<string, string>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => values?.[name] ?? '')
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      settings: {},
      groupsByWorktree: {},
      unifiedTabsByWorktree: mocks.tabs,
      setTabCustomLabel: mocks.setTabCustomLabel,
      setActiveWorktree: mocks.setActiveWorktree,
      getKnownWorktreeById: () => ({ id: 'wt-acme' })
    })
  }
}))
vi.mock('@/lib/agent-session/messaging/running-agent-targets', () => ({
  deriveRunningAgentSendTargets: () => mocks.targets,
  deriveStatuslessStructuredAgentSendTargets: () => []
}))
vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab', () => ({
  launchAgentInNewTabWithOutcome: mocks.launch
}))
vi.mock('./hq-today-actions', () => ({
  agentPaneKeys: () => new Set<string>(),
  sendHqAgentMessage: vi.fn(),
  waitForNewAgentPane: vi.fn(async () => 'tab-ann:leaf')
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  structuredSessionOpenFeedback: { gone: vi.fn(), hostCannotOpen: vi.fn(), unavailable: vi.fn() }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetForOwnerEnvironment: () => ({ kind: 'local' })
}))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  getExecutionHostIdForWorktree: () => undefined,
  runtimeEnvironmentIdOrLocalUnlessTwin: () => null
}))
vi.mock('@/runtime/local-structured-session-tabs-sync/inventory-refresh', () => ({
  refreshLocalStructuredSessionWorktreeTabs: mocks.refreshTabs
}))
vi.mock('./hq-chat-open', () => ({
  openChatInShownHq: mocks.openShown,
  openHqChat: mocks.openHqChat
}))

import { launchHqCommand, startHqChatWithPrompt } from './hq-ask-chat'
import { sendHqRoutePromptTo } from '../pulse-bell/hq-route-send'
import { hqChatKey } from './hq-chat-list'
import { openHqHistoryEntry, tryOpenHqHistoryEntry } from './hq-history-open'
import { hqChatPicked } from './hq-chat-ask'
import { RevealParams } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'

const fromChat = { ORCA_AGENT_SESSION_ID: 'sess-lead' }
const ownerTerminal = {}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.targets.length = 0
  for (const key of Object.keys(mocks.tabs)) {
    delete mocks.tabs[key]
  }
  mocks.targets.push({
    kind: 'structured-session',
    status: 'eligible',
    sessionId: 'sess-ann',
    paneKey: 'tab-ann:leaf',
    tabId: 'tab-ann'
  })
})

describe('CLI: a chat started by another chat stays in the background', () => {
  it('tells an agent chat (session id, a Claude Code or Codex TUI) from the owner’s terminal', () => {
    expect(launchedByAgentChat(fromChat)).toBe(true)
    expect(launchedByAgentChat({ ORCA_AGENT_SESSION_ID: '  ' })).toBe(false)
    expect(launchedByAgentChat({ CLAUDECODE: '1' })).toBe(true)
    expect(launchedByAgentChat({ CODEX_THREAD_ID: 'thread-ann' })).toBe(true)
    expect(launchedByAgentChat({ CODEX_THREAD_ID: '' })).toBe(false)
    expect(launchedByAgentChat(ownerTerminal)).toBe(false)
  })

  it('`agent launch --focus` switches only when the owner typed it', () => {
    expect(agentLaunchPresentation(true, ownerTerminal)).toBe('focused')
    expect(agentLaunchPresentation(true, fromChat)).toBe('background')
    expect(agentLaunchPresentation(false, ownerTerminal)).toBe('background')
    expect(agentLaunchPresentation(false, fromChat)).toBe('background')
  })

  it('`worktree create --activate` from a chat opens nothing; --run-hooks keeps the setup', () => {
    expect(worktreeCreateActivation({ activate: true, runHooks: false }, ownerTerminal)).toEqual({
      activate: true,
      runHooks: false
    })
    expect(worktreeCreateActivation({ activate: false, runHooks: true }, ownerTerminal)).toEqual({
      activate: true,
      runHooks: true
    })
    expect(worktreeCreateActivation({ activate: true, runHooks: false }, fromChat)).toEqual({
      activate: false,
      runHooks: false
    })
    expect(worktreeCreateActivation({ activate: true, runHooks: true }, fromChat)).toEqual({
      activate: false,
      runHooks: false,
      setupDecision: 'run'
    })
    expect(worktreeCreateActivation({ activate: false, runHooks: false }, fromChat)).toEqual({
      activate: false,
      runHooks: false
    })
  })
})

describe('HQ+ list: a regroup does not scroll the list again', () => {
  it('scrolls the picked row once; the same row remounted stays put, another one scrolls', () => {
    const reveal = { current: null as string | null }
    expect(hqPlusRevealOnMount(reveal, 'wt::tab-ann')).toBe(true)
    expect(hqPlusRevealOnMount(reveal, 'wt::tab-ann')).toBe(false)
    expect(hqPlusRevealOnMount(reveal, 'wt::tab-bob')).toBe(true)
  })

  it('without the list’s memory a row scrolls as before', () => {
    expect(hqPlusRevealOnMount(null, 'wt::tab-ann')).toBe(true)
  })
})

describe('HQ+: a chat the router or a reply starts', () => {
  it('starts in the background and opens nothing', async () => {
    const started = await startHqChatWithPrompt('wt-acme', 'hi', 'Acme chat', { show: false })
    expect(started.ok).toBe(true)
    expect(mocks.launch).toHaveBeenCalledWith(expect.objectContaining({ activate: false }))
    expect(mocks.setTabCustomLabel).toHaveBeenCalledWith('tab-ann', 'Acme chat', {
      recordInteraction: false
    })
    expect(mocks.openShown).not.toHaveBeenCalled()
    expect(mocks.openHqChat).not.toHaveBeenCalled()
  })

  it('the owner’s own button still shows the chat', async () => {
    await startHqChatWithPrompt('wt-acme', 'hi', 'Acme chat')
    expect(mocks.launch).toHaveBeenCalledWith(expect.not.objectContaining({ activate: false }))
    expect(mocks.openShown).toHaveBeenCalledWith('wt-acme', 'tab-ann')
  })

  it('a chat the owner starts from HQ is shown to him', async () => {
    expect(launchHqCommand('wt-acme', 'hi')).toEqual({ ok: true })
    await vi.waitFor(() => expect(mocks.openShown).toHaveBeenCalledWith('wt-acme', 'tab-ann'))
    vi.clearAllMocks()
    // A night run takes nothing on his screen.
    expect(launchHqCommand('wt-acme', 'hi', { show: false })).toEqual({ ok: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mocks.launch).toHaveBeenCalledWith(expect.objectContaining({ activate: false }))
    expect(mocks.setActiveWorktree).not.toHaveBeenCalled()
    expect(mocks.openShown).not.toHaveBeenCalled()
  })

  it('a refused launch is a failure (Codex 15.11)', () => {
    mocks.launch.mockReturnValueOnce({ refused: { ok: false, reason: 'not-ready' } })
    expect(launchHqCommand('wt-acme', 'go')).toMatchObject({ ok: false })
  })

  it('a chat the owner picks while his own new chat starts keeps his selection (Codex r2)', async () => {
    let settle: (value: unknown) => void = () => undefined
    mocks.launch.mockReturnValueOnce({
      surface: { kind: 'host-published' },
      structuredSettlement: new Promise((resolve) => {
        settle = resolve
      })
    })
    const started = startHqChatWithPrompt('wt-acme', 'hi', 'Acme chat')
    await Promise.resolve()
    hqChatPicked()
    settle({ kind: 'structured', sessionId: 'sess-ann' })
    await started
    expect(mocks.setTabCustomLabel).toHaveBeenCalledWith('tab-ann', 'Acme chat', {
      recordInteraction: false
    })
    expect(mocks.openShown).not.toHaveBeenCalled()
    expect(mocks.openHqChat).not.toHaveBeenCalled()
  })

  it('«New chat in X» leaves the owner where they are; the toast’s Open is their switch', async () => {
    const sent = await sendHqRoutePromptTo(
      { kind: 'new', worktreeId: 'wt-acme', name: 'Acme chat' },
      'hi'
    )
    expect(sent).toEqual({ sent: true, sessionId: 'sess-ann' })
    expect(mocks.launch).toHaveBeenCalledWith(expect.objectContaining({ activate: false }))
    expect(mocks.openShown).not.toHaveBeenCalled()
    expect(mocks.openHqChat).not.toHaveBeenCalled()
    const [message, options] = mocks.toast.success.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } }
    ]
    expect(message).toBe('Started a new chat: Acme chat')
    expect(options.action.label).toBe('Open')
    options.action.onClick()
    expect(mocks.openHqChat).toHaveBeenCalledWith(hqChatKey('wt-acme', 'tab-ann'))
  })

  it('Open names the chat the launch started, not another one that appeared first (Codex r1)', async () => {
    mocks.targets.push({
      kind: 'structured-session',
      status: 'eligible',
      sessionId: 'sess-bob',
      paneKey: 'tab-bob:leaf',
      tabId: 'tab-bob'
    })
    mocks.launch.mockReturnValueOnce({
      surface: { kind: 'host-published' },
      structuredSettlement: Promise.resolve({ kind: 'structured', sessionId: 'sess-bob' }),
      promptDeliveryResult: Promise.resolve({ delivered: true })
    })
    const sent = await sendHqRoutePromptTo(
      { kind: 'new', worktreeId: 'wt-acme', name: 'Acme chat' },
      'hi'
    )
    expect(sent).toEqual({ sent: true, sessionId: 'sess-bob' })
    expect(mocks.setTabCustomLabel).toHaveBeenCalledWith('tab-bob', 'Acme chat', {
      recordInteraction: false
    })
    const [, options] = mocks.toast.success.mock.calls[0] as [
      string,
      { action: { onClick: () => void } }
    ]
    options.action.onClick()
    expect(mocks.openHqChat).toHaveBeenCalledWith(hqChatKey('wt-acme', 'tab-bob'))
  })
})

describe('A closed chat brought back by a reply or the router (revive)', () => {
  it('asks the host to republish it unselected and opens nothing', async () => {
    mocks.rpc.mockResolvedValueOnce({
      ok: true,
      sessionId: 'sess-ann',
      workspaceId: 'wt-acme',
      agent: 'claude'
    })
    const outcome = await tryOpenHqHistoryEntry(
      { worktreeId: 'wt-acme', tabId: 'tab-ann', sessionId: 'sess-ann' },
      { show: false }
    )
    expect(mocks.rpc).toHaveBeenCalledWith(
      { kind: 'local' },
      'agentSession.reveal',
      { sessionId: 'sess-ann', activate: false },
      expect.anything()
    )
    expect(outcome).toBe('unavailable')
    expect(mocks.openHqChat).not.toHaveBeenCalled()
  })

  it('the owner’s own open reveals as before, without the key', async () => {
    await tryOpenHqHistoryEntry({ worktreeId: 'wt-acme', tabId: 'tab-ann', sessionId: 'sess-ann' })
    expect(mocks.rpc).toHaveBeenCalledWith(
      { kind: 'local' },
      'agentSession.reveal',
      { sessionId: 'sess-ann' },
      expect.anything()
    )
  })

  it('a slow History restore does not take over a newer pick or Ask HQ (Codex r3)', async () => {
    const reopen = async (pickMeanwhile: boolean): Promise<void> => {
      let answer: (value: unknown) => void = () => undefined
      mocks.rpc.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve
        })
      )
      mocks.refreshTabs.mockImplementationOnce(async () => {
        mocks.tabs['wt-acme'] = [
          { id: 'tab-ann', contentType: 'agent-session', entityId: 'sess-ann' }
        ]
      })
      const opening = openHqHistoryEntry({
        worktreeId: 'wt-acme',
        tabId: 'tab-ann',
        sessionId: 'sess-ann'
      })
      await Promise.resolve()
      if (pickMeanwhile) {
        hqChatPicked()
      }
      answer({ ok: true, sessionId: 'sess-ann', workspaceId: 'wt-acme', agent: 'claude' })
      await opening
      delete mocks.tabs['wt-acme']
    }
    await reopen(true)
    expect(mocks.openHqChat).not.toHaveBeenCalled()
    await reopen(false)
    expect(mocks.openHqChat).toHaveBeenCalledWith(hqChatKey('wt-acme', 'tab-ann'), {
      byAsk: false
    })
  })

  it('the host takes only `activate: false`', () => {
    expect(RevealParams.safeParse({ sessionId: 'sess-ann', activate: false }).success).toBe(true)
    expect(RevealParams.safeParse({ sessionId: 'sess-ann', activate: true }).success).toBe(false)
    expect(RevealParams.safeParse({ sessionId: 'sess-ann' }).success).toBe(true)
  })
})
