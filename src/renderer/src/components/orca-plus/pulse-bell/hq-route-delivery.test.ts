import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const toast = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  loading: vi.fn(() => 'wait'),
  dismiss: vi.fn()
}))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ unifiedTabsByWorktree: {} }) }
}))
import { sendHqRoutePromptTo } from './hq-route-send'

const target = { kind: 'chat', chat: { sessionId: 'lead', worktreeId: '', title: 'Lead' } } as const
const card = { id: 'card', refId: 'ref' }
const pending = {
  ok: false,
  reason: 'no-chat',
  intakeStatus: 'pending',
  waitingFor: 'lead',
  canCheck: true
}
const sendToChat = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  sendToChat.mockReset()
  vi.stubGlobal('window', { api: { pulseBell: { sendToChat } } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('waits for a sleeping chat without an error, sends once and says where it went', async () => {
  sendToChat
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(pending)
    .mockResolvedValue({ ok: true, deliveredTo: 'lead' })
  const first = sendHqRoutePromptTo(target, 'text', card)
  await vi.advanceTimersByTimeAsync(0)
  // A second press while the first is under way asks nothing.
  expect(await sendHqRoutePromptTo(target, 'text', card)).toEqual({ sent: false, sessionId: null })
  await vi.advanceTimersByTimeAsync(10_000)

  expect(await first).toEqual({ sent: true, sessionId: 'lead' })
  expect(sendToChat.mock.calls.map(([, , chosen]) => chosen.check)).toEqual([undefined, true, true])
  expect(toast.error).not.toHaveBeenCalled()
  expect(toast.dismiss).toHaveBeenCalledWith('wait')
  expect(toast.success).toHaveBeenCalledTimes(1)
  expect(toast.info).not.toHaveBeenCalled()
})

it('stops spinning within seconds when the chat is busy, and still says when it took the message', async () => {
  sendToChat.mockResolvedValue(pending)
  const sent = sendHqRoutePromptTo(target, 'text', { ...card, id: 'busy' })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(toast.info).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(3 * 60_000)

  // The same notice, not a second one, and it goes away by itself.
  expect(toast.loading).toHaveBeenCalledTimes(1)
  expect(toast.info.mock.calls).toEqual([
    [expect.stringContaining('«Lead»'), { id: 'wait', duration: expect.any(Number) }]
  ])
  expect(toast.success).not.toHaveBeenCalled()

  sendToChat.mockResolvedValue({ ok: true, deliveredTo: 'lead' })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(await sent).toEqual({ sent: true, sessionId: 'lead' })
  expect(toast.success).toHaveBeenCalledTimes(1)
  expect(sendToChat.mock.calls.slice(1).every(([, , chosen]) => chosen.check)).toBe(true)
})

it('stops at a refusal and never sends again by itself', async () => {
  sendToChat
    .mockResolvedValueOnce(pending)
    .mockResolvedValue({ ok: false, reason: 'no-chat', intakeStatus: 'rejected' })
  const sent = sendHqRoutePromptTo(target, 'text', card)
  await vi.advanceTimersByTimeAsync(60_000)
  expect((await sent).sent).toBe(false)
  expect(sendToChat).toHaveBeenCalledTimes(2)
  expect(toast.error).toHaveBeenCalledTimes(1)
})

it('never repeats by itself a send whose repeat could submit again', async () => {
  sendToChat.mockResolvedValue({ ...pending, canCheck: undefined })
  const sent = sendHqRoutePromptTo(target, 'text', card)
  await vi.advanceTimersByTimeAsync(60_000)
  expect((await sent).sent).toBe(false)
  expect(sendToChat).toHaveBeenCalledTimes(1)
  expect(toast.error).not.toHaveBeenCalled()
})

it("a check that finds the router's own send taken is not the owner's send", async () => {
  sendToChat
    .mockResolvedValueOnce(pending)
    .mockResolvedValue({ ...pending, intakeStatus: 'routed', waitingFor: 'router-chat' })
  const sent = sendHqRoutePromptTo(target, 'text', card)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await sent).toEqual({ sent: false, sessionId: null })
  expect(sendToChat).toHaveBeenCalledTimes(2)
  expect(toast.error).not.toHaveBeenCalled()
})
