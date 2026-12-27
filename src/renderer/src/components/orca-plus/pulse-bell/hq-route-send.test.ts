import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  open: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() }
}))

vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ unifiedTabsByWorktree: {} }) } }))
vi.mock('../hq/hq-ask-chat', () => ({ startHqChatWithPrompt: mocks.start }))
vi.mock('../hq/hq-history-open', () => ({ openHqHistoryEntry: mocks.open }))

import { sendHqRoutePrompt, sendHqRoutePromptTo } from './hq-route-send'

const target = { kind: 'new', worktreeId: 'wt', name: 'Acme chat' } as const

describe('sendHqRoutePromptTo', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns the new chat session id so the log names the real chat, not «new»', async () => {
    mocks.start.mockResolvedValue({
      ok: true,
      chat: { sessionId: 'sess-123' },
      delivered: Promise.resolve(true),
      sessionId: Promise.resolve('sess-123')
    })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: true, sessionId: 'sess-123' })
    expect(await sendHqRoutePrompt(target, 'hi')).toBe(true)
  })

  it('has no session id when the new chat pane was not found, and none when the launch failed', async () => {
    mocks.start.mockResolvedValueOnce({
      ok: true,
      chat: null,
      delivered: Promise.resolve(true),
      sessionId: Promise.resolve(null)
    })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: true, sessionId: null })
    mocks.start.mockResolvedValueOnce({ ok: false, message: 'no' })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: false, sessionId: null })
  })

  it('counts a terminal chat as sent only once its prompt is delivered (Codex r3)', async () => {
    mocks.start.mockResolvedValueOnce({
      ok: true,
      chat: null,
      delivered: Promise.resolve(true),
      sessionId: Promise.resolve(null)
    })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: true, sessionId: null })
    mocks.start.mockResolvedValueOnce({
      ok: true,
      chat: null,
      delivered: Promise.resolve(false),
      sessionId: Promise.resolve(null)
    })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: false, sessionId: null })
    expect(mocks.toast.error).toHaveBeenCalledTimes(1)
  })

  it('keeps the card when the new chat tab is there but its prompt was not delivered (Codex fix 03.12)', async () => {
    const chat = { sessionId: 'sess-9', tabId: 't9' }
    mocks.start.mockResolvedValueOnce({
      ok: true,
      chat,
      delivered: Promise.resolve(false),
      sessionId: Promise.resolve(null)
    })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: false, sessionId: null })
    mocks.start.mockResolvedValueOnce({
      ok: true,
      chat,
      delivered: null,
      sessionId: Promise.resolve(null)
    })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: false, sessionId: null })
    expect(mocks.toast.success).not.toHaveBeenCalled()
    expect(mocks.toast.error).toHaveBeenCalledTimes(2)
  })
})

describe('a closed chat the card offers to reopen', () => {
  const chat = { sessionId: 'asker', worktreeId: 'wt', title: 'Ann export' }
  const closed = { kind: 'chat', chat } as const
  const card = { id: 'card-1', refId: 'ref-1' }
  const sendToChat = vi.fn()
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    vi.stubGlobal('window', { api: { pulseBell: { sendToChat, list: async () => [] } } })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('two clicks open it once and hand it one message', async () => {
    mocks.open.mockResolvedValue('opened')
    sendToChat
      .mockResolvedValueOnce({ ok: false, reason: 'chat-closed' })
      .mockResolvedValueOnce({ ok: false, reason: 'chat-closed' })
      .mockResolvedValue({ ok: true, deliveredTo: 'asker' })
    const first = sendHqRoutePromptTo(closed, 'hi', card)
    const second = sendHqRoutePromptTo(closed, 'hi', card)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await first).toMatchObject({ sent: true, sessionId: 'asker' })
    expect((await second).sent).toBe(false)
    expect(sendToChat).toHaveBeenCalledTimes(3)
    // The first opens it; the last only lists it, as no tab is in this store.
    expect(mocks.open.mock.calls.filter(([, ask]) => !ask.quiet)).toHaveLength(1)
  })

  it.each(['gone', 'host-cannot-open'])('its workspace is %s: says so at once', async (outcome) => {
    mocks.open.mockResolvedValue(outcome)
    sendToChat.mockResolvedValue({ ok: false, reason: 'chat-closed' })
    const say = vi.fn()
    const sent = sendHqRoutePromptTo(closed, 'hi', card, undefined, say)
    await vi.advanceTimersByTimeAsync(0)
    expect(await sent).toEqual({ sent: false, sessionId: null })
    expect(sendToChat).toHaveBeenCalledTimes(1)
    expect(say).toHaveBeenCalledWith(expect.stringMatching(/reopened/))
  })
})
