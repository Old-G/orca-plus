// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import type { HqChatItem } from '../hq/hq-chat-list'

const NOW = Date.UTC(2026, 0, 10, 12)
const mocks = vi.hoisted(() => ({ rows: [] as unknown[], open: vi.fn() }))
vi.mock('@/lib/window-activity/use-now', () => ({ useNow: () => Date.UTC(2026, 0, 10, 12) }))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ agentStatusByPaneKey: { projection: { list: () => mocks.rows } } })
  }
}))
vi.mock('@/lib/agent-session/navigation/native-chat-open-subagent', () => ({
  openNativeChatSubagent: mocks.open
}))

import { HeadquartersFeed } from './HeadquartersFeed'
import { headquartersSubagents, showHeadquartersSubagent } from './headquarters-subagents'

afterEach(() => {
  cleanup()
  mocks.open.mockClear()
})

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
    startedAt: NOW - 9 * 60_000,
    childRow: { providerId: `agent-${name}` }
  }))
  return {
    kind: 'chat',
    worktreeId: 'w',
    tab: { entityId: 'a' },
    card: { paneKey: 'pane', subagents: subagents.map((item) => ({ id: item.name, ...item })) }
  } as unknown as HqChatItem
}
const working = (name: string) => ({ name, dotState: 'working' })
const feed = (item?: HqChatItem, onOpen = vi.fn()) => (
  <HeadquartersFeed
    cards={[card]}
    current={null}
    notice={null}
    collapsed
    drafts={new Map()}
    subagents={item && { bySession: headquartersSubagents([item]), onOpen }}
    onPick={() => {}}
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

it('a press opens the subagent inside its chat', () => {
  const item = chat(working('A'))
  const onOpen = vi.fn()
  const { getByTitle } = render(feed(item, onOpen))
  fireEvent.click(getByTitle('A'))
  expect(onOpen.mock.calls[0][0]).toMatchObject({ id: 'A', session: 'a' })
  showHeadquartersSubagent(item, 'A')
  expect(mocks.open).toHaveBeenCalledWith('pane', 'agent-A')
  mocks.rows = []
  showHeadquartersSubagent(item, 'A')
  expect(mocks.open).toHaveBeenCalledTimes(1)
})
