// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'

const openChat = vi.fn<(id: string) => Promise<string>>()
vi.mock('../hq/hq-open-chat-or-lead-live', () => ({
  openHqRouterChat: (id: string) => openChat(id),
  openExactBoardChat: async () => ({ kind: 'none' }),
  openHqChatOrLeadLive: async () => ({ kind: 'none' })
}))

import { HqPlusRouterCardView } from './HqPlusRouterCard'
import { HqPlusRouterAnswerView } from './HqPlusRouterAnswer'

const AT = 1_800_000_000_000
const route = {
  target: 'chat-ann',
  targetTitle: 'Ann retro',
  repoId: null,
  project: 'Store',
  level: 'worker',
  how: 'thread',
  why: 'Ann answers here',
  auto: false,
  alternatives: [],
  confidence: null,
  model: null
} as const
const base = {
  channel: 'D100',
  ts: '1800000000.000100',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'Can you check the label?',
  links: [],
  files: [],
  permalink: null,
  at: AT,
  repoId: null,
  project: 'Store',
  summary: '',
  route
} as unknown as HqIntake
const item = (intake: HqIntake): PulseInboxItem => {
  const bell = hqIntakeBellItem(intake)
  return {
    id: 'item-1',
    kind: HQ_INTAKE_KIND,
    title: bell.title,
    body: bell.body ?? null,
    urgency: 'normal',
    refKind: null,
    refId: bell.refId ?? null,
    actions: [],
    dedupeKey: null,
    createdAt: AT,
    readAt: null,
    doneAt: null,
    doneAction: null
  }
}

const closeIntake = vi.fn<(...args: unknown[]) => Promise<void>>()
const sendToChat = vi.fn(async () => ({ ok: true }))
const skipWaitingReply = vi.fn(async () => undefined)

beforeEach(() => {
  closeIntake.mockReset().mockResolvedValue(undefined)
  openChat.mockReset()
  ;(window as unknown as { api: unknown }).api = {
    pulseBell: { closeIntake, sendToChat, skipWaitingReply }
  }
})
afterEach(cleanup)

const show = (extra: Partial<HqIntake>): void => {
  const intake = { ...base, ...extra } as HqIntake
  render(<HqPlusRouterCardView card={{ item: item(intake), intake }} now={AT} onTake={vi.fn()} />)
}
const press = (name: string): void => void fireEvent.click(screen.getByRole('button', { name }))
const taken = { chat: 'chat-old', title: 'Old work', at: AT, report: null } as HqIntake['taken']

const kinds: [string, Partial<HqIntake>, string, string][] = [
  ['new', {}, 'Skip', 'skipped'],
  ['delivery pending', { deliveryPending: true }, 'Skip', 'skipped'],
  [
    'nobody took it',
    { notMine: [{ chat: 'chat-ann', title: 'Ann retro', reason: 'no' }] } as Partial<HqIntake>,
    'Skip',
    'skipped'
  ],
  ['no pick', { route: undefined }, 'Skip', 'skipped'],
  ['ClickUp', { channel: 'clickup' }, 'Skip', 'skipped'],
  ['merge request', { channel: 'gitlab' }, 'Skip', 'skipped'],
  ['mail', { channel: 'mail' }, 'Skip', 'skipped'],
  ['sent', { sent: { chat: 'chat-old', title: 'Old work', at: AT } }, 'Close', 'ok'],
  ['taken', { taken }, 'Close', 'skipped']
]

describe('every Router card can be closed without its chat', () => {
  it.each(kinds)('%s', (_kind, extra, button, action) => {
    openChat.mockReturnValue(new Promise(() => {}))
    show(extra)
    if (extra.taken || extra.sent) {
      // A chat that never answers must not lock the close.
      press('Open chat')
    }
    press(button)
    expect(closeIntake).toHaveBeenCalledTimes(1)
    expect(closeIntake.mock.calls[0].slice(0, 2)).toEqual(['item-1', action])
    expect(sendToChat).not.toHaveBeenCalled()
  })

  it('a person’s answer', async () => {
    const reply = {
      waitingId: 'w1',
      sessionId: 'chat-old',
      worktreeId: null,
      author: 'Ann',
      question: 'Is it green?',
      reply: 'Yes',
      replyTs: '1800000000.000200',
      replyLink: null,
      link: null,
      project: null
    }
    openChat.mockReturnValue(new Promise(() => {}))
    render(
      <HqPlusRouterAnswerView
        card={{ item: item(base), reply: reply as never }}
        now={AT}
        onTake={vi.fn()}
      />
    )
    press('Open chat')
    press('Skip')
    await vi.waitFor(() => expect(skipWaitingReply).toHaveBeenCalledWith('w1', '1800000000.000200'))
    expect(sendToChat).not.toHaveBeenCalled()
  })
})

it('a sent card its chat gave back says so, and the next Close skips it', async () => {
  closeIntake.mockRejectedValueOnce(
    new Error("Error invoking remote method 'hqIntake:close': Error: The chat gave this back.")
  )
  show({ sent: { chat: 'chat-old', title: 'Old work', at: AT } })
  press('Close')
  expect(await screen.findByText('The chat gave this back.')).toBeTruthy()
  press('Close')
  expect(closeIntake.mock.calls.map((call) => call[1])).toEqual(['ok', 'skipped'])
})

describe('Skip while a delivery check runs', () => {
  afterEach(() => void vi.useRealTimers())

  it('leaves a delivered message closed as sent', async () => {
    let answer = (_: unknown): void => {}
    sendToChat.mockReturnValueOnce(new Promise((done) => (answer = done)) as never)
    show({ deliveryPending: true })
    press('Check status')
    press('Skip')
    answer({ ok: true, deliveredTo: 'chat-ann' })
    await vi.waitFor(() => expect(closeIntake).toHaveBeenCalled())
    await new Promise((done) => setTimeout(done, 20))
    expect(closeIntake.mock.calls.map((call) => call[1])).toEqual(['sent'])
  })

  it('still closes when the check never answers', async () => {
    vi.useFakeTimers()
    sendToChat.mockReturnValueOnce(new Promise(() => {}))
    show({ deliveryPending: true })
    press('Check status')
    press('Skip')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(closeIntake.mock.calls.map((call) => call[1])).toEqual(['skipped'])
  })
})

it('a taken card whose chat is gone closes and says why', async () => {
  openChat.mockResolvedValue('none')
  show({ taken })
  press('Open chat')
  expect((await screen.findByRole('status')).textContent).toContain('This chat is closed')
  expect(closeIntake).not.toHaveBeenCalled()
  press('Close')
  expect(closeIntake).toHaveBeenCalledWith(
    'item-1',
    'skipped',
    'Already in work · «Old work»',
    null,
    expect.any(String)
  )
})

it('a guessed Lead leaves the taken card open; the real chat closes it', async () => {
  openChat.mockResolvedValueOnce('lead').mockResolvedValueOnce('chat')
  show({ taken })
  press('Open chat')
  expect((await screen.findByRole('status')).textContent).toContain('likely Lead')
  expect(closeIntake).not.toHaveBeenCalled()
  press('Open chat')
  await vi.waitFor(() => expect(closeIntake).toHaveBeenCalledTimes(1))
})

it.each([
  ['store', 'New chat in Store'],
  [null, 'HQ dispatcher']
])('a closed chat offered to reopen, project %s: a new chat stays a choice', (repoId, button) => {
  show({ route: { ...route, alternatives: [], repoId, reopen: true } })
  expect(screen.getByText('Ann retro · closed, Send reopens it')).toBeTruthy()
  expect(screen.getByRole('button', { name: button })).toBeTruthy()
})
