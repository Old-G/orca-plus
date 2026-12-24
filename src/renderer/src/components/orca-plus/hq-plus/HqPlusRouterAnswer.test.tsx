// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { hqRouterModeUpdate, type HqRouterMode } from '../../../../../shared/hq-router-mode'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import {
  HQ_WAITING_REPLY_KIND,
  type HqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { useAppStore } from '@/store'
import { hqPlusHasRouterPage, hqPlusRouterCards, hqPlusSideRows } from './hq-plus-router'
import { HqPlusRouterRow } from './HqPlusRouter'
import { HqPlusRouterAnswerView } from './HqPlusRouterAnswer'

afterEach(cleanup)

const TS = '1792184260.000100'
const ref: HqWaitingReplyRef = {
  waitingId: 'w1',
  sessionId: 'chat-1',
  worktreeId: null,
  project: 'Store',
  question: 'Phone hours?',
  askedAt: 1,
  author: 'Ann',
  replyTs: TS,
  reply: 'Sun–Thu',
  replyLink: 'https://acme.slack.com/archives/DANN001/p1792184260000100',
  link: null
}
const item = (id: string, kind: string, refId: string | null): PulseInboxItem => ({
  id,
  kind,
  title: id,
  body: null,
  urgency: 'urgent',
  refKind: null,
  refId,
  actions: [],
  dedupeKey: id,
  createdAt: 1,
  readAt: null,
  doneAt: null,
  doneAction: null
})
const answer = (id: string, extra: Partial<HqWaitingReplyRef> = {}): PulseInboxItem =>
  item(id, HQ_WAITING_REPLY_KIND, JSON.stringify({ ...ref, ...extra }))
const intake = (
  id: string,
  ts: string,
  more?: string[],
  extra: Partial<HqIntake> = {}
): PulseInboxItem =>
  item(
    id,
    HQ_INTAKE_KIND,
    hqIntakeBellItem({
      channel: 'DANN001',
      ts,
      threadTs: null,
      author: 'Ann',
      authorSlackId: 'UANN',
      venue: 'dm',
      text: 'Sun–Thu',
      links: [],
      files: [],
      permalink: null,
      at: 1,
      repoId: null,
      project: null,
      summary: '',
      byHand: true,
      ...(more ? { more } : {}),
      ...extra
    }).refId ?? null
  )
const row = (inbox: PulseInboxItem): HqPlusCard =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the filter reads
  ({ kind: 'card', id: `inbox:${inbox.id}`, open: true, inbox }) as unknown as HqPlusCard
const ids = (items: PulseInboxItem[], manual: boolean) => ({
  router: hqPlusRouterCards(items, manual).map((entry) => entry.item.id),
  side: hqPlusSideRows(items.map(row), manual).map((one) => one.id)
})

it('manual mode puts an answer from a person on the Router page, not in the side feed', () => {
  const approve = item('approve', 'outgoing-approval', null)
  expect(ids([answer('a'), approve], true)).toEqual({ router: ['a'], side: ['inbox:approve'] })
  expect(ids([answer('a'), approve], false)).toEqual({
    router: [],
    side: ['inbox:a', 'inbox:approve']
  })
  // Back in Auto an answer that came in Manual still waits on the Router page.
  expect(ids([answer('a', { byHand: true })], false)).toEqual({ router: ['a'], side: [] })
  // One message, one card; a burst with more in it than the answer keeps its own.
  expect(ids([answer('a'), intake('same', TS)], true)).toEqual({ router: ['a'], side: [] })
  expect(ids([answer('a'), intake('wider', TS, ['1792184290.000100'])], true).router).toEqual([
    'a',
    'wider'
  ])
  // A 🆕 on the answer asks for a new chat; a conversation may hold a newer request.
  const own = [{ newMark: true }, { conversationId: 'c1', lastTs: '1792184290.000100' }]
  for (const extra of own) {
    expect(ids([answer('a'), intake('own', TS, undefined, extra)], true).router).toEqual([
      'a',
      'own'
    ])
  }
})

it('a screen without the Router page keeps the cards in its feed', () => {
  expect(hqPlusHasRouterPage('board', false)).toBe(true)
  expect(hqPlusHasRouterPage('board', true)).toBe(false)
  expect(hqPlusHasRouterPage('map', false)).toBe(false)
})

it('the Router counter counts answers held in manual', async () => {
  const mode = (next: HqRouterMode): void =>
    useAppStore.setState({ settings: hqRouterModeUpdate({}, next, 1) as never })
  ;(window as unknown as { api: unknown }).api = {
    pulseBell: {
      list: async () => [answer('a'), answer('b', { waitingId: 'w2', byHand: true })],
      onChanged: () => () => undefined
    }
  }
  mode('manual')
  await act(async () => void render(<HqPlusRouterRow open={false} onOpen={() => undefined} />))
  expect(screen.getByText('2 to check')).toBeTruthy()
  act(() => mode('auto'))
  expect(screen.getByText('1 to check')).toBeTruthy()
})

it('the card says why Pass to chat did not work and what to press', async () => {
  ;(window as unknown as { api: unknown }).api = {
    pulseBell: {
      passWaitingReply: async () => ({ ok: false, reason: 'no-chat', noTarget: true })
    }
  }
  render(
    <HqPlusRouterAnswerView
      card={{ item: answer('a'), reply: ref }}
      now={2}
      onTake={() => undefined}
    />
  )
  await act(async () => void fireEvent.click(screen.getByText('Pass to chat')))
  expect(
    screen.getByText(/not clear which chat should get this answer now\. Press «Other chat…»/)
  ).toBeTruthy()
  expect(screen.queryByText(/Could not finish this action/)).toBeNull()
})
