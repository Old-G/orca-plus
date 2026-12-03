import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ start: vi.fn(), toast: { error: vi.fn(), success: vi.fn() } }))

vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ unifiedTabsByWorktree: {} }) } }))
vi.mock('../hq/hq-ask-chat', () => ({ startHqChatWithPrompt: mocks.start }))

import { sendHqRoutePrompt, sendHqRoutePromptTo } from './hq-route-send'

const target = { kind: 'new', worktreeId: 'wt', name: 'Acme chat' } as const

describe('sendHqRoutePromptTo', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns the new chat session id so the log names the real chat, not «new»', async () => {
    mocks.start.mockResolvedValue({ ok: true, chat: { sessionId: 'sess-123' } })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: true, sessionId: 'sess-123' })
    expect(await sendHqRoutePrompt(target, 'hi')).toBe(true)
  })

  it('has no session id when the new chat pane was not found, and none when the launch failed', async () => {
    mocks.start.mockResolvedValueOnce({ ok: true, chat: null })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: true, sessionId: null })
    mocks.start.mockResolvedValueOnce({ ok: false, message: 'no' })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: false, sessionId: null })
  })

  it('counts a terminal chat as sent only once its prompt is delivered (Codex r3)', async () => {
    mocks.start.mockResolvedValueOnce({ ok: true, chat: null, delivered: Promise.resolve(true) })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: true, sessionId: null })
    mocks.start.mockResolvedValueOnce({ ok: true, chat: null, delivered: Promise.resolve(false) })
    expect(await sendHqRoutePromptTo(target, 'hi')).toEqual({ sent: false, sessionId: null })
    expect(mocks.toast.error).toHaveBeenCalledTimes(1)
  })
})
