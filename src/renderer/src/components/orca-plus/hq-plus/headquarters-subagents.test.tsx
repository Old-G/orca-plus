// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import type { HqChatItem } from '../hq/hq-chat-list'

const NOW = Date.UTC(2026, 0, 10, 12)
const mocks = vi.hoisted(() => ({ rows: [] as unknown[] }))
vi.mock('@/lib/window-activity/use-now', () => ({ useNow: () => Date.UTC(2026, 0, 10, 12) }))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      agentStatusByPaneKey: { projection: { list: () => mocks.rows } }
    })
  }
}))

import { HeadquartersFeed } from './HeadquartersFeed'
import { headquartersSubagents } from './headquarters-subagents'

afterEach(cleanup)

const card: HeadquartersCard = {
  workId: 'chat:a',
  revision: 0,
  room: 'work',
  project: 'Store',
  title: 'Order cancellation',
  goal: '',
  origin: 'Chat',
  plan: null,
  lead: 'a',
  worktreeId: null,
  address: null,
  members: ['a'],
  closed: false,
  chatOpen: true,
  review: false,
  state: 'going',
  finished: 0,
  total: 0,
  next: 'Open chat',
  decision: '',
  at: NOW,
  questions: [],
  decisions: []
}

const chat = (...subagents: { name: string; dotState: string; failed?: true }[]) => {
  mocks.rows = subagents.map(({ name }) => ({
    paneKey: name,
    startedAt: NOW - 9 * 60_000
  }))
  return {
    kind: 'chat',
    worktreeId: 'w',
    tab: { entityId: 'a' },
    card: { paneKey: 'pane', subagents: subagents.map((item) => ({ id: item.name, ...item })) }
  } as unknown as HqChatItem
}
const working = (name: string) => ({ name, dotState: 'working' })
const feed = (item?: HqChatItem, onPick = vi.fn()) => (
  <HeadquartersFeed
    cards={[card]}
    current={null}
    notice={null}
    collapsed
    drafts={new Map()}
    subagents={item && headquartersSubagents([item])}
    onPick={onPick}
  />
)
const rows = (item: HqChatItem) =>
  [...render(feed(item)).container.querySelectorAll('button[title]')]
    .filter((row) => !row.hasAttribute('aria-expanded'))
    .map((row) => row.textContent)

it('a chat without subagents keeps its row as it was', () => {
  expect(renderToStaticMarkup(feed(chat()))).toBe(renderToStaticMarkup(feed()))
})

it('shows one subagent with its time', () => {
  expect(rows(chat(working('Read the logs')))).toEqual(['Read the logs9m'])
})

it('shows three of five, the one that waits for the owner first', () => {
  const five = chat(...['A', 'B', 'C', 'D'].map(working), { name: 'E', dotState: 'blocked' })
  expect(rows(five)).toEqual(['ENeeds you9m', 'A9m', 'B9m'])
  expect(document.body.textContent).toContain('2 more')
})

it('asks for the owner only where a subagent waits, not where one failed', () => {
  const both = chat(
    { name: 'A', dotState: 'blocked', failed: true },
    { name: 'B', dotState: 'idle' }
  )
  expect(rows(both)).toEqual(['A9m', 'B9m'])
})

it('a press on a subagent opens its chat, as the row does', () => {
  const onPick = vi.fn()
  const { getByTitle, getByText } = render(feed(chat(working('A')), onPick))
  fireEvent.click(getByTitle('A'))
  fireEvent.click(getByText('Order cancellation'))
  expect(onPick.mock.calls.map(([picked]) => picked)).toEqual([card, card])
})

it("a work row lists its lead chat's subagents only, since a press opens the lead chat", () => {
  const view = render(
    <HeadquartersFeed
      cards={[{ ...card, lead: 'lead', members: ['lead', 'a'] }]}
      current={null}
      notice={null}
      collapsed
      drafts={new Map()}
      subagents={headquartersSubagents([chat(working('A'))])}
      onPick={() => {}}
    />
  )
  expect(view.queryByTitle('A')).toBeNull()
})
