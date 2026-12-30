// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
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
      agentStatusByPaneKey: { projection: { list: () => mocks.rows } },
      activeView: 'hq',
      setActiveView: () => {},
      setSidebarOpen: () => {}
    })
  }
}))

import { HeadquartersFeed } from './HeadquartersFeed'
import {
  openNativeChatSubagent,
  useNativeChatOpenSubagent
} from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { openHqScreen } from '../hq/hq-view'
import { headquartersSubagents, useHeadquartersSubagents } from './headquarters-subagents'

afterEach(() => {
  cleanup()
  openNativeChatSubagent('pane', null)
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
    key: 'chat-a',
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

/** The panel shows `item`; a press answers through the real store of open subagents. */
const pressing = (item: HqChatItem) => {
  const show = vi.fn()
  const seen = vi.fn()
  const { result, rerender, unmount } = renderHook(
    ({ shown }: { shown: HqChatItem | null }) => ({
      ...useHeadquartersSubagents(shown, show, seen),
      open: useNativeChatOpenSubagent('pane')?.agentId
    }),
    { initialProps: { shown: item as HqChatItem | null } }
  )
  return { result, rerender, unmount, show, seen }
}

it('a press opens the subagent inside its chat', () => {
  const item = chat(working('A'))
  const onOpen = vi.fn()
  const { getByTitle } = render(feed(item, onOpen))
  fireEvent.click(getByTitle('A'))
  expect(onOpen.mock.calls[0][0]).toMatchObject({ id: 'A', session: 'a' })
  const { result, show } = pressing(item)
  act(() => result.current.press(item, 'A'))
  expect(show).toHaveBeenCalledWith(item)
  expect(result.current.open).toBe('agent-A')
})

it('a chat under its subagent is read only once the subagent is closed', () => {
  const item = chat(working('A'))
  const { result, seen } = pressing(item)
  act(() => result.current.press(item, 'A'))
  expect(seen).not.toHaveBeenCalled()
  act(() => openNativeChatSubagent('pane', null))
  expect(seen).toHaveBeenCalledExactlyOnceWith(item)
})

it('a subagent that has just ended leaves its chat, which is read at once', () => {
  const item = chat(working('A'))
  const { result, show, seen } = pressing(item)
  act(() => result.current.press(item, 'A'))
  mocks.rows = []
  act(() => result.current.press(item, 'A'))
  expect(result.current.open).toBeUndefined()
  expect(show).toHaveBeenCalledWith(item)
  expect(seen).toHaveBeenCalledExactlyOnceWith(item)
})

it('a chat left under its subagent comes back uncovered, and still unread', () => {
  const item = chat(working('A'))
  const { result, rerender, seen } = pressing(item)
  act(() => result.current.press(item, 'A'))
  rerender({ shown: null })
  expect(result.current.open).toBeUndefined()
  rerender({ shown: item })
  expect(seen).not.toHaveBeenCalled()
})

it('the bell or the row of the covered chat shows the chat itself', () => {
  const item = chat(working('A'))
  const { result } = pressing(item)
  act(() => result.current.press(item, 'A'))
  act(() => openHqScreen('chats'))
  expect(result.current.open).toBeUndefined()
  act(() => result.current.press(item, 'A'))
  act(() => result.current.uncover(item))
  expect(result.current.open).toBeUndefined()
})

it('a subagent the reader opened inside the chat stays when the chat is left', () => {
  const { result, rerender } = pressing(chat(working('A')))
  act(() => openNativeChatSubagent('pane', 'agent-A'))
  rerender({ shown: null })
  expect(result.current.open).toBe('agent-A')
})
