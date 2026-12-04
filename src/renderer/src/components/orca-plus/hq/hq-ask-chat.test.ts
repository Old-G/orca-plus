import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const settings: { hqAskSessionId: string | null } = { hqAskSessionId: null }
  const targets: Record<string, unknown>[] = []
  return {
    settings,
    targets,
    updateSettings: vi.fn(async () => undefined),
    setTabCustomLabel: vi.fn(),
    launch: vi.fn((): unknown => ({ surface: { kind: 'host-published' } })),
    send: vi.fn(async () => ({ ok: true }) as const),
    waitForPane: vi.fn(async () => 'tab-new:leaf'),
    openShown: vi.fn(() => true),
    openHqChat: vi.fn()
  }
})

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      settings: mocks.settings,
      updateSettings: mocks.updateSettings,
      setTabCustomLabel: mocks.setTabCustomLabel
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
  sendHqAgentMessage: mocks.send,
  waitForNewAgentPane: mocks.waitForPane
}))
vi.mock('./hq-chat-open', () => ({
  openChatInShownHq: mocks.openShown,
  openHqChat: mocks.openHqChat
}))

import {
  HQ_STATUS_UPDATE_PROMPT,
  askHq,
  hqAskChatName,
  startHqAskSession,
  startHqChatWithPrompt,
  startHqStatusUpdate
} from './hq-ask-chat'

const chat = (sessionId: string, paneKey: string, tabId: string) => ({
  kind: 'structured-session',
  status: 'eligible',
  sessionId,
  paneKey,
  tabId
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.settings.hqAskSessionId = null
  mocks.targets.length = 0
})

describe('askHq', () => {
  it('starts the standing chat with the skill named, remembers it and shows it in HQ', async () => {
    mocks.targets.push(chat('s-new', 'tab-new:leaf', 'tab-new'))
    await expect(askHq('wt-hq', '  что решили про возвраты? ')).resolves.toEqual({ ok: true })
    expect(mocks.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: 'wt-hq',
        prompt: 'Спроси HQ (скилл ask-hq): что решили про возвраты?'
      })
    )
    expect(mocks.updateSettings).toHaveBeenCalledWith({ hqAskSessionId: 's-new' })
    expect(mocks.setTabCustomLabel).toHaveBeenCalledWith('tab-new', 'Ask HQ', {
      recordInteraction: false
    })
    expect(mocks.openShown).toHaveBeenCalledWith('wt-hq', 'tab-new')
  })

  it('sends later questions to the same chat instead of starting another', async () => {
    mocks.settings.hqAskSessionId = 's-ask'
    mocks.targets.push(chat('s-other', 'tab-o:leaf', 'tab-o'), chat('s-ask', 'tab-a:leaf', 'tab-a'))
    await askHq('wt-hq', 'а что Петя ответил?')
    expect(mocks.launch).not.toHaveBeenCalled()
    expect(mocks.send).toHaveBeenCalledWith(
      { paneKey: 'tab-a:leaf', worktreeId: 'wt-hq' },
      'а что Петя ответил?'
    )
    expect(mocks.openShown).toHaveBeenCalledWith('wt-hq', 'tab-a')
  })

  it('starts a new chat when the remembered one was closed, and opens HQ on chats if needed', async () => {
    mocks.settings.hqAskSessionId = 's-gone'
    mocks.openShown.mockReturnValueOnce(false)
    mocks.targets.push(chat('s-new', 'tab-new:leaf', 'tab-new'))
    await askHq('wt-hq', 'кто ждёт от меня ответа?')
    expect(mocks.launch).toHaveBeenCalledOnce()
    expect(mocks.openHqChat).toHaveBeenCalledOnce()
  })
})

describe('startHqAskSession (HQ+)', () => {
  it('opens a new HQ chat for every send, with the words as they are, even beside the standing one', async () => {
    mocks.settings.hqAskSessionId = 's-ask'
    mocks.targets.push(
      chat('s-ask', 'tab-a:leaf', 'tab-a'),
      chat('s-new', 'tab-new:leaf', 'tab-new')
    )
    await expect(startHqAskSession('wt-hq', '  проверь ожидания по Пете ')).resolves.toEqual({
      ok: true
    })
    expect(mocks.send).not.toHaveBeenCalled()
    expect(mocks.launch).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'wt-hq', prompt: 'проверь ожидания по Пете' })
    )
    expect(mocks.updateSettings).not.toHaveBeenCalled()
    expect(mocks.setTabCustomLabel).toHaveBeenCalledWith('tab-new', 'проверь ожидания по Пете', {
      recordInteraction: false
    })
  })

  it('names the chat after the first words, short', () => {
    expect(hqAskChatName('a\n b')).toBe('a b')
    expect(hqAskChatName('x'.repeat(60))).toBe(`${'x'.repeat(47)}…`)
  })
})

describe('startHqStatusUpdate', () => {
  it('opens a fresh HQ chat with the status-update skill and leaves the Ask HQ chat alone', async () => {
    mocks.targets.push(chat('s-status', 'tab-new:leaf', 'tab-new'))
    await expect(startHqStatusUpdate('wt-hq')).resolves.toEqual({ ok: true })
    expect(mocks.launch).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'wt-hq', prompt: HQ_STATUS_UPDATE_PROMPT })
    )
    expect(HQ_STATUS_UPDATE_PROMPT).toContain('status-update')
    expect(mocks.updateSettings).not.toHaveBeenCalled()
    expect(mocks.setTabCustomLabel).toHaveBeenCalledWith('tab-new', 'Status update', {
      recordInteraction: false
    })
    expect(mocks.openShown).toHaveBeenCalledWith('wt-hq', 'tab-new')
  })
})

describe('a launch the new-tab path refused (Codex 15.11)', () => {
  it('fails at once instead of waiting for a pane that never comes', async () => {
    mocks.launch.mockReturnValueOnce({ refused: { ok: false, reason: 'not-ready' } })
    const started = await startHqStatusUpdate('wt-hq')
    expect(started).toMatchObject({ ok: false })
    expect(mocks.waitForPane).not.toHaveBeenCalled()
  })
})

describe('a launch whose host answers late (Codex 04.12)', () => {
  it('never takes another chat that opened meanwhile for it; its own tab when the surface names one', async () => {
    vi.useFakeTimers()
    try {
      mocks.targets.push(chat('s-other', 'tab-new:leaf', 'tab-new'))
      mocks.launch.mockReturnValueOnce({
        surface: { kind: 'host-published' },
        structuredSettlement: new Promise(() => undefined)
      })
      const late = startHqChatWithPrompt('wt-hq', 'p', 'n', { show: false })
      await vi.advanceTimersByTimeAsync(6_000)
      await expect(late).resolves.toMatchObject({ ok: true, chat: null })

      mocks.targets.push(chat('s-mine', 'tab-mine:leaf', 'tab-mine'))
      mocks.launch.mockReturnValueOnce({
        surface: { kind: 'local-chat', tabId: 'tab-mine' },
        structuredSettlement: new Promise(() => undefined)
      })
      const own = startHqChatWithPrompt('wt-hq', 'p', 'n', { show: false })
      await vi.advanceTimersByTimeAsync(6_000)
      await expect(own).resolves.toMatchObject({ ok: true, chat: { sessionId: 's-mine' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('still names the chat it started once the host settles after the wait (Codex r2)', async () => {
    vi.useFakeTimers()
    try {
      let settle: (value: unknown) => void = () => undefined
      mocks.launch.mockReturnValueOnce({
        surface: { kind: 'host-published' },
        structuredSettlement: new Promise((resolve) => {
          settle = resolve
        })
      })
      const late = startHqChatWithPrompt('wt-hq', 'p', 'n', { show: false })
      await vi.advanceTimersByTimeAsync(6_000)
      const started = await late
      expect(started).toMatchObject({ ok: true, chat: null })
      settle({ kind: 'structured', sessionId: 's-late' })
      await expect(started.ok ? started.sessionId : null).resolves.toBe('s-late')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a late first launch never replaces the standing chat a newer question started (Codex r3)', async () => {
    vi.useFakeTimers()
    try {
      let settleFirst: (value: unknown) => void = () => undefined
      mocks.launch.mockReturnValueOnce({
        surface: { kind: 'host-published' },
        structuredSettlement: new Promise((resolve) => {
          settleFirst = resolve
        })
      })
      const first = askHq('wt-hq', 'first')
      await vi.advanceTimersByTimeAsync(6_000)
      await first
      mocks.launch.mockReturnValueOnce({
        surface: { kind: 'host-published' },
        structuredSettlement: Promise.resolve({ kind: 'structured', sessionId: 's-second' })
      })
      const second = askHq('wt-hq', 'second')
      await vi.advanceTimersByTimeAsync(6_000)
      await second
      expect(mocks.updateSettings).toHaveBeenLastCalledWith({ hqAskSessionId: 's-second' })
      settleFirst({ kind: 'structured', sessionId: 's-first' })
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.updateSettings).not.toHaveBeenCalledWith({ hqAskSessionId: 's-first' })
    } finally {
      vi.useRealTimers()
    }
  })
})
