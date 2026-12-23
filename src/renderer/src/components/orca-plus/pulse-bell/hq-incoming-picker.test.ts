import { scoutHandoff } from '../slack-requests/hq-legacy-scout'
import { afterEach, expect, it, vi } from 'vitest'
import {
  readHqWaitingReplyRef,
  HQ_WAITING_REPLY_KIND
} from '../../../../../shared/hq-waiting-reply-bell'
import { sendHqWaitingReplyTo, replyPrompt } from './hq-waiting-reply-reservation'
import { passHqWaitingReply } from './hq-waiting-reply-actions'

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  open: vi.fn(),
  error: vi.fn(),
  offer: vi.fn()
}))
vi.mock('sonner', () => ({
  toast: Object.assign(mocks.offer, { success: vi.fn(), error: mocks.error })
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ unifiedTabsByWorktree: {} }) } }))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('../hq/hq-ask-chat', () => ({ startHqChatWithPrompt: mocks.start }))
vi.mock('../hq/hq-history-open', () => ({ openHqHistoryEntry: mocks.open }))
const refId = JSON.stringify({
  waitingId: 'waiting',
  sessionId: 'asker',
  worktreeId: 'work',
  project: 'example',
  question: 'Ready?',
  askedAt: 10,
  author: 'Reviewer',
  replyTs: '11.1',
  reply: 'Yes',
  link: null
})
const ref = readHqWaitingReplyRef(refId)!
const prompt = replyPrompt(ref, 'Yes', { projectName: 'example', note: '' })
const target = { kind: 'new' as const, worktreeId: 'work', name: 'Task' }

function entry() {
  const item = {
    id: 'item',
    kind: HQ_WAITING_REPLY_KIND,
    refId,
    doneAt: null,
    actions: [] as { id: string }[]
  }
  const bridge = {
    list: vi.fn(async () => [item]),
    incomingReview: vi.fn(),
    passWaitingReply: vi.fn(async () => ({
      ok: false,
      reason: 'chat-closed',
      liveSessionId: 'asker',
      prompt
    })),
    prepareIntakeStart: vi.fn(async () => null),
    sendToChat: vi.fn(async () => ({ ok: false, reason: 'chat-closed' })),
    skipWaitingReply: vi.fn()
  }
  vi.stubGlobal('window', { api: { pulseBell: bridge } })
  return { item, bridge }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('does not fall back to a renderer launch when admission refuses the original answer', async () => {
  const { bridge } = entry()
  expect((await sendHqWaitingReplyTo(ref, target, prompt)).sent).toBe(false)
  expect(bridge.prepareIntakeStart).toHaveBeenCalledWith('work', prompt, { id: 'item', refId })
  expect(mocks.start).not.toHaveBeenCalled()
  expect(bridge.skipWaitingReply).not.toHaveBeenCalled()
})

it('routes the closed-chat New chat action through the same gate', async () => {
  vi.useFakeTimers()
  const { bridge } = entry()
  await passHqWaitingReply(ref)
  const options = mocks.offer.mock.calls[0]?.[1] as { cancel: { onClick: () => void } }
  options.cancel.onClick()
  await vi.advanceTimersByTimeAsync(0)
  expect(bridge.prepareIntakeStart).toHaveBeenCalledWith('work', prompt, { id: 'item', refId })
  expect(mocks.start).not.toHaveBeenCalled()
  expect(bridge.skipWaitingReply).not.toHaveBeenCalled()
})

it('retains the original identity on reopen and stops retries once that answer is held', async () => {
  vi.useFakeTimers()
  const { item, bridge } = entry()
  mocks.open.mockImplementationOnce(async () => {
    item.actions = [{ id: 'hq-incoming-review' }]
  })
  const send = sendHqWaitingReplyTo(
    ref,
    { kind: 'chat', chat: { sessionId: 'other', worktreeId: 'work', title: 'Other' } },
    prompt
  )
  await vi.advanceTimersByTimeAsync(2000)
  expect((await send).sent).toBe(false)
  expect(bridge.sendToChat).toHaveBeenCalledExactlyOnceWith('other', prompt, { id: 'item', refId })
  expect(bridge.skipWaitingReply).not.toHaveBeenCalled()
})

it('does not reopen a destination when the first attempted delivery became held', async () => {
  const { item, bridge } = entry()
  bridge.sendToChat.mockImplementationOnce(async () => {
    item.actions = [{ id: 'hq-incoming-review' }]
    return { ok: false, reason: 'chat-closed' }
  })
  const result = await sendHqWaitingReplyTo(
    ref,
    {
      kind: 'chat',
      chat: { sessionId: 'other', worktreeId: 'work', title: 'Other' }
    },
    prompt
  )
  expect(result.sent).toBe(false)
  expect(mocks.open).not.toHaveBeenCalled()
  expect(bridge.skipWaitingReply).not.toHaveBeenCalled()
})

it('opens a covered Notes request through one exact waiting row only in legacy mode', async () => {
  const { item, bridge } = entry()
  const root = 'C000001:1799999999.000000'
  item.refId = JSON.stringify({
    ...ref,
    replyLink:
      'https://example.slack.com/archives/C000001/p1800000001000000?thread_ts=1799999999.000000'
  })
  bridge.incomingReview.mockResolvedValue({ kind: 'mode', mode: 'legacy' })
  const available = await scoutHandoff(root)
  expect(available).toBeTruthy()
  if (!available) {
    throw new Error('No covered scout action')
  }
  await available.submit('work', 'known source')
  expect(bridge.prepareIntakeStart).toHaveBeenCalledExactlyOnceWith('work', 'known source', {
    id: item.id,
    refId: item.refId,
    scoutId: root
  })
  expect(await scoutHandoff('C000002:1799999999.000000')).toBe(false)
  item.actions = [{ id: 'hq-incoming-review' }]
  expect(await available.current()).toBe(false)
  item.actions = []
  bridge.incomingReview.mockResolvedValue({ kind: 'mode', mode: 'manual' })
  expect(await scoutHandoff(root)).toBe(false)
  expect(bridge.prepareIntakeStart).toHaveBeenCalledTimes(1)
})
