import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(() => 'wait'),
    dismiss: vi.fn()
  })
)
vi.mock('sonner', () => ({ toast }))
const tabs = vi.hoisted(() => ({ open: {} as Record<string, unknown[]> }))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ unifiedTabsByWorktree: tabs.open }) }
}))
import {
  hqInboxCardId,
  isHqCardSettling,
  refuseSecondHqAnswer,
  settleHqCard
} from '../hq-plus/hq-card-settling'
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
const tab = (entityId: string, label: string) => ({ contentType: 'agent-session', entityId, label })

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  tabs.open = {}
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

it('says what is known and stops spinning within seconds when the chat is busy', async () => {
  // An earlier press went to another chat: the note names the one that has the message.
  tabs.open = { wt: [tab('other', 'Other chat')] }
  sendToChat.mockResolvedValue({ ...pending, waitingFor: 'other' })
  const sent = sendHqRoutePromptTo(target, 'text', { ...card, id: 'busy' })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(toast.info).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(3 * 60_000)

  // The same notice, not a second one, and it goes away by itself.
  expect(toast.loading).toHaveBeenCalledTimes(1)
  expect(toast.info.mock.calls).toEqual([
    [
      expect.stringContaining('«Other chat» has not taken the message yet'),
      { id: 'wait', duration: expect.any(Number) }
    ]
  ])
  expect(toast.success).not.toHaveBeenCalled()

  sendToChat.mockResolvedValue({ ok: true, deliveredTo: 'lead' })
  await vi.advanceTimersByTimeAsync(20_000)
  expect(await sent).toEqual({ sent: true, sessionId: 'lead' })
  expect(toast.success).toHaveBeenCalledTimes(1)
  expect(sendToChat.mock.calls.slice(1).every(([, , chosen]) => chosen.check)).toBe(true)
})

const settle = (id: string): string => {
  const cardId = hqInboxCardId(id)
  settleHqCard(cardId, async () => {
    const { sent } = await sendHqRoutePromptTo(target, 'text', { ...card, id })
    return sent ? { ok: true } : { ok: false, message: 'Not taken' }
  })
  return cardId
}

it('keeps the card away while the message waits in an open chat, for an hour at most', async () => {
  tabs.open = { wt: [tab('lead', 'Lead')] }
  sendToChat.mockResolvedValue(pending)
  const cardId = settle('held')
  await vi.advanceTimersByTimeAsync(59 * 60_000)
  expect(isHqCardSettling(cardId)).toBe(true)
  // A message may wait long, so past the first minute the checks are rare.
  expect(sendToChat.mock.calls.length).toBeLessThan(300)

  await vi.advanceTimersByTimeAsync(2 * 60_000)
  expect(isHqCardSettling(cardId)).toBe(false)
})

it.each([
  // A card sent to several projects elsewhere: main holds it for them, and no chat has this message.
  ['no chat is named', { ...pending, waitingFor: undefined }, 'No chat has taken the message yet'],
  ['the chat is not open here', pending, 'No chat has taken the message yet']
])('brings the card back after a minute when %s', async (_name, answer, said) => {
  sendToChat.mockResolvedValue(answer)
  const cardId = settle(`nobody ${_name}`)
  await vi.advanceTimersByTimeAsync(59_000)
  expect(isHqCardSettling(cardId)).toBe(true)
  expect(toast.info.mock.calls).toEqual([[expect.stringContaining(said), expect.anything()]])
  await vi.advanceTimersByTimeAsync(2_000)
  expect(isHqCardSettling(cardId)).toBe(false)
  // The card is locked while the checks go on: ten minutes, not the hour of a named chat.
  expect(refuseSecondHqAnswer(cardId)).toBe(true)
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(refuseSecondHqAnswer(cardId)).toBe(false)
})

it('brings the card back when the chat closes before it takes the message', async () => {
  tabs.open = { wt: [tab('lead', 'Lead')] }
  sendToChat.mockResolvedValue(pending)
  const cardId = settle('closed')
  await vi.advanceTimersByTimeAsync(20 * 60_000)
  expect(isHqCardSettling(cardId)).toBe(true)
  tabs.open = {}
  await vi.advanceTimersByTimeAsync(20_000)
  expect(isHqCardSettling(cardId)).toBe(false)
  expect(refuseSecondHqAnswer(cardId)).toBe(false)
})

it('brings the card back when main falls silent, and takes it off again once main answers', async () => {
  tabs.open = { wt: [tab('lead', 'Lead')] }
  const answer = (after: number) => () =>
    new Promise((resolve) => setTimeout(() => resolve(pending), after))
  sendToChat.mockResolvedValueOnce(pending).mockImplementationOnce(answer(5 * 60_000))
  sendToChat.mockResolvedValue(pending)
  const cardId = settle('silent')
  await vi.advanceTimersByTimeAsync(2 * 60_000)
  expect(isHqCardSettling(cardId)).toBe(true)
  await vi.advanceTimersByTimeAsync(2 * 60_000)
  expect(isHqCardSettling(cardId)).toBe(false)
  await vi.advanceTimersByTimeAsync(2 * 60_000)
  expect(isHqCardSettling(cardId)).toBe(true)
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
