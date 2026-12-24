// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ reopen: vi.fn<(...args: unknown[]) => Promise<string>>() }))
vi.mock('../hq/hq-history-open', async (original) => ({
  ...(await original<object>()),
  tryOpenHqHistoryEntry: mocks.reopen
}))

import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { hqPlusLook } from '../../../../../shared/hq-plus-kinds'
import {
  HQ_WAITING_REPLY_ACTION,
  HQ_WAITING_REPLY_KIND
} from '../../../../../shared/hq-waiting-reply-bell'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { HqPlusCardView } from './HqPlusCard'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('an answer in the feed reopens its closed chat by itself, else names this card’s own buttons', async () => {
  const closed = {
    ok: false,
    reason: 'chat-closed',
    liveSessionId: 'chat-9',
    liveWorktreeId: 'wt-9',
    prompt: 'Ann answered'
  }
  const passWaitingReply = vi.fn(async () => closed)
  vi.stubGlobal('api', { pulseBell: { passWaitingReply, markRead: vi.fn(async () => {}) } })
  mocks.reopen.mockResolvedValueOnce('gone')
  const reply = {
    waitingId: 'w1',
    sessionId: 'chat-1',
    worktreeId: 'wt-1',
    project: 'acme',
    question: 'Which hours?',
    askedAt: 1,
    author: 'Ann',
    replyTs: '1.1',
    reply: 'Sun–Thu',
    link: null
  }
  const inbox: PulseInboxItem = {
    id: 'reply-1',
    kind: HQ_WAITING_REPLY_KIND,
    title: 'Ann replied',
    body: null,
    urgency: 'urgent',
    refKind: 'waiting',
    refId: JSON.stringify(reply),
    actions: [
      { id: HQ_WAITING_REPLY_ACTION.deliver, label: 'Pass to chat' },
      { id: HQ_WAITING_REPLY_ACTION.open, label: 'Open chat' },
      { id: HQ_WAITING_REPLY_ACTION.skip, label: 'Skip' }
    ],
    dedupeKey: null,
    createdAt: 1,
    readAt: null,
    doneAt: null,
    doneAction: null
  }
  const card = {
    kind: 'card',
    id: 'inbox:reply-1',
    type: 'reply',
    open: true,
    at: Date.now(),
    room: null,
    project: 'acme',
    address: null,
    sessionId: 'chat-1',
    title: 'Ann',
    body: 'Sun–Thu',
    done: null,
    entry: null,
    inbox,
    report: null
  } as unknown as HqPlusCard
  render(
    <HqPlusCardView
      card={card}
      look={hqPlusLook(card)}
      flash={false}
      hqPath={null}
      hqWorktreeId={null}
      when="12:00"
      threadLabel={null}
      onThread={null}
      chat={null}
      onOpenChat={null}
      onOpenLink={() => {}}
      onOpenReport={() => {}}
      onNotNow={null}
      onChanged={() => {}}
      expanded
      onExpand={() => {}}
      onToWork={() => {}}
    />
  )
  const send = screen.getByRole('button', { name: 'Send answer to chat' })
  await act(async () => void fireEvent.click(send))
  await vi.waitFor(() => expect(mocks.reopen).toHaveBeenCalledTimes(1))
  const why = await screen.findByText(/could not be opened/)
  const named = /«(.+)»/.exec(why.textContent ?? '')?.[1] ?? ''
  expect(screen.getByRole('button', { name: named })).toBeTruthy()
})
