import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqWaitingReplyRef } from '../../../../../shared/hq-waiting-reply-bell'

const mocks = vi.hoisted(() => ({
  open: vi.fn(async () => {}),
  tryOpen: vi.fn(async () => 'opened'),
  pass: vi.fn(),
  skip: vi.fn(async () => {}),
  success: vi.fn(),
  error: vi.fn(),
  offer: vi.fn(),
  call: vi.fn(async () => ({ ok: true })),
  start: vi.fn()
}))

vi.mock('../hq/hq-history-open', () => ({
  openHqHistoryEntry: mocks.open,
  tryOpenHqHistoryEntry: mocks.tryOpen
}))
vi.mock('sonner', () => ({
  toast: Object.assign(mocks.offer, { success: mocks.success, error: mocks.error })
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ unifiedTabsByWorktree: { wt2: [{ id: 'structured-agent-session-s2' }] } })
  }
}))
vi.mock('../hq/hq-ask-chat', () => ({ startHqChatWithPrompt: mocks.start }))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, values: Record<string, string> = {}) =>
    fallback.replace(/{{(\w+)}}/g, (_all, name: string) => values[name] ?? '')
}))

import { watchHqCards } from '../hq-plus/hq-card-settling'
import { passHqWaitingReply, runHqWaitingReplyAction } from './hq-waiting-reply-actions'

const ref: HqWaitingReplyRef = {
  waitingId: 'w1',
  sessionId: 's1',
  worktreeId: 'wt1',
  project: 'voice',
  question: 'Phone hours',
  askedAt: 1,
  author: 'Анна',
  replyTs: '1.1',
  reply: 'Sun–Thu',
  link: null
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    api: {
      pulseBell: { passWaitingReply: mocks.pass, skipWaitingReply: mocks.skip },
      runtime: { call: mocks.call }
    }
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('passHqWaitingReply', () => {
  it('passes the answer straight to a live chat', async () => {
    mocks.pass.mockResolvedValueOnce({ ok: true })
    expect(await passHqWaitingReply(ref)).toBe(true)
    expect(mocks.open).not.toHaveBeenCalled()
    expect(mocks.success).toHaveBeenCalled()
  })

  it('brings a closed chat back and tries again until it takes the answer', async () => {
    mocks.pass
      .mockResolvedValueOnce({ ok: false, reason: 'chat-closed' })
      .mockResolvedValueOnce({ ok: false, reason: 'chat-closed' })
      .mockResolvedValueOnce({ ok: true })
    const passed = passHqWaitingReply(ref)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await passed).toBe(true)
    // T6: the chat comes back to the list only; the owner's open chat stays.
    expect(mocks.open).toHaveBeenCalledWith(
      { worktreeId: 'wt1', sessionId: 's1', tabId: 'structured-agent-session-s1' },
      { show: false, quiet: false }
    )
    expect(mocks.pass).toHaveBeenCalledTimes(3)
  })

  it('offers Reopen or New chat when the live end of the chain is closed', async () => {
    mocks.pass.mockResolvedValueOnce({
      ok: false,
      reason: 'chat-closed',
      liveSessionId: 's2',
      prompt: 'Анна answered: Sun–Thu'
    })
    expect(await passHqWaitingReply(ref)).toBe(false)
    expect(mocks.open).not.toHaveBeenCalled()
    const options = mocks.offer.mock.calls[0]?.[1] as {
      action: { label: string; onClick: () => void }
      cancel: { label: string; onClick: () => void }
    }
    expect([options.action.label, options.cancel.label]).toEqual(['Reopen', 'New chat'])
    // Codex fix 03.12: a started chat whose prompt was not delivered keeps the answer's card.
    mocks.start.mockResolvedValueOnce({
      ok: true,
      chat: null,
      delivered: Promise.resolve(false),
      sessionId: Promise.resolve(null)
    })
    options.cancel.onClick()
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.skip).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalledTimes(1)
    mocks.start.mockResolvedValueOnce({
      ok: true,
      chat: null,
      delivered: Promise.resolve(true),
      sessionId: Promise.resolve(null)
    })
    options.cancel.onClick()
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.start).toHaveBeenCalledWith('wt2', 'Анна answered: Sun–Thu', 'Анна: answer')
    expect(mocks.skip).toHaveBeenCalledTimes(1)
    // Router v3 T2b: the new chat has the answer — delivered, not skipped.
    expect(mocks.skip).toHaveBeenCalledWith('w1', '1.1', true, null)
    mocks.pass.mockResolvedValueOnce({ ok: false, reason: 'chat-closed' })
    mocks.pass.mockResolvedValueOnce({ ok: true })
    options.action.onClick()
    await vi.advanceTimersByTimeAsync(2_000)
    // T6: the owner clicked Reopen — the chat is shown.
    expect(mocks.open).toHaveBeenCalledWith(
      { worktreeId: 'wt2', sessionId: 's2', tabId: 'structured-agent-session-s2' },
      { show: true, quiet: false }
    )
  })

  it('starts one new chat per answer while its delivery is pending (Codex 03.12 r1)', async () => {
    mocks.pass.mockResolvedValueOnce({
      ok: false,
      reason: 'chat-closed',
      liveSessionId: 's2',
      prompt: 'Анна answered: Sun–Thu'
    })
    await passHqWaitingReply(ref)
    const options = mocks.offer.mock.calls.at(-1)?.[1] as {
      action: { onClick: () => void }
      cancel: { onClick: () => void }
    }
    let deliver: (value: boolean) => void = () => {}
    mocks.start.mockResolvedValue({
      ok: true,
      chat: null,
      delivered: new Promise<boolean>((resolve) => {
        deliver = resolve
      }),
      sessionId: Promise.resolve(null)
    })
    options.cancel.onClick()
    await vi.advanceTimersByTimeAsync(0)
    options.cancel.onClick()
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.start).toHaveBeenCalledTimes(1)
    // Pass and Reopen are held too while the new chat may still take the answer (Codex 04.12).
    expect(await passHqWaitingReply(ref)).toBe(false)
    options.action.onClick()
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.pass).toHaveBeenCalledTimes(1)
    deliver(false)
    await vi.advanceTimersByTimeAsync(0)
    options.cancel.onClick()
    await vi.advanceTimersByTimeAsync(0)
    // A failed delivery lets the owner try again.
    expect(mocks.start).toHaveBeenCalledTimes(2)
  })

  it('says so when the answer was already handled', async () => {
    mocks.pass.mockResolvedValueOnce({ ok: false, reason: 'gone' })
    expect(await passHqWaitingReply(ref)).toBe(false)
    expect(mocks.error).toHaveBeenCalledWith(
      'This answer was already handled or has changed. Press «Open chat» to check.',
      expect.anything()
    )
  })
})

describe('Pass on a card with New chat and Other chat of its own', () => {
  const closed = {
    ok: false,
    reason: 'chat-closed',
    liveSessionId: 's9',
    liveWorktreeId: 'wt9',
    prompt: 'Анна answered: Sun–Thu'
  }
  const buttons = { open: 'To chat', other: 'Send to…' }
  let leave: () => void = () => {}
  beforeEach(() => {
    leave = watchHqCards()
  })
  afterEach(() => leave())

  it('brings the closed chat back by itself and gives it the answer once', async () => {
    mocks.pass
      .mockResolvedValueOnce(closed)
      .mockResolvedValueOnce(closed)
      .mockResolvedValueOnce({ ok: true })
    const say = vi.fn()
    const place = { say, buttons }
    const first = passHqWaitingReply(ref, place)
    const second = passHqWaitingReply(ref, place)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await first).toBe(true)
    expect(await second).toBe(false)
    expect(mocks.tryOpen).toHaveBeenCalledExactlyOnceWith(
      { worktreeId: 'wt9', sessionId: 's9', tabId: 'structured-agent-session-s9' },
      { show: false }
    )
    expect(mocks.pass).toHaveBeenCalledTimes(3)
    expect(mocks.offer).not.toHaveBeenCalled()
    expect(mocks.error).not.toHaveBeenCalled()
    expect(say).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('on its way to a chat'))
  })

  it.each([
    ['a chat that cannot be opened', closed, 'Send to…'],
    ['no chat to name', { ok: false, reason: 'no-chat', noTarget: true }, 'Send to…'],
    // Another chat would get a second copy when the first one has the answer already.
    ['a send that is not confirmed', { ok: false, reason: 'no-chat' }, 'To chat'],
    ['an answer that has changed', { ok: false, reason: 'no-chat', edited: true }, 'To chat']
  ])('says one line on the card after %s', async (_name, result, button) => {
    mocks.tryOpen.mockResolvedValueOnce('gone')
    mocks.pass.mockResolvedValue(result)
    const say = vi.fn()
    expect(await passHqWaitingReply(ref, { say, buttons })).toBe(false)
    expect(say).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`«${button}»`))
    expect(mocks.error).not.toHaveBeenCalled()
    expect(mocks.offer).not.toHaveBeenCalled()
    mocks.pass.mockReset()
  })

  it('tells the owner in a toast when HQ+ was left meanwhile', async () => {
    leave()
    mocks.pass.mockResolvedValueOnce({ ok: false, reason: 'no-chat', noTarget: true })
    await passHqWaitingReply(ref, { say: vi.fn(), buttons })
    expect(mocks.error).toHaveBeenCalledTimes(1)
    leave = watchHqCards()
  })
})

describe('runHqWaitingReplyAction', () => {
  it('skips without passing anything on', async () => {
    await expect(runHqWaitingReplyAction(ref, 'reply-skip')).resolves.toBe(true)
    expect(mocks.skip).toHaveBeenCalledWith('w1', '1.1')
    expect(mocks.pass).not.toHaveBeenCalled()
  })

  it.each(['reply-skip', 'reply-close'])(
    'refuses %s while the answer is on its way to a chat',
    async (action) => {
      let taken: (result: { ok: boolean }) => void = () => {}
      mocks.pass.mockReturnValueOnce(new Promise((resolve) => (taken = resolve)))
      const passing = passHqWaitingReply(ref)
      await expect(runHqWaitingReplyAction(ref, action)).resolves.toBe(false)
      expect(mocks.skip).not.toHaveBeenCalled()
      expect(mocks.call).not.toHaveBeenCalled()
      expect(mocks.error).toHaveBeenCalledTimes(1)
      taken({ ok: true })
      await passing
      await expect(runHqWaitingReplyAction(ref, action)).resolves.toBe(true)
      expect(mocks.skip).toHaveBeenCalledTimes(1)
    }
  )

  // 14.11: HQ+ closes the card on the click and brings it back when the answer did not go through.
  it('says false when Pass could not deliver', async () => {
    mocks.pass.mockResolvedValueOnce({ ok: false, reason: 'gone' })
    await expect(runHqWaitingReplyAction(ref, 'reply-deliver')).resolves.toBe(false)
  })
})
