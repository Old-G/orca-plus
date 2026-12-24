import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import type { HqFeedResult } from '../../../src/shared/hq-plus-screen'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: 'Text',
  View: 'View'
}))
vi.mock('./hq-overview-phone-theme', () => ({ useOverviewPalette: () => ({}) }))
vi.mock('./hq-plus-phone-feed', () => ({
  hqPlusPhoneChatSession: (chat: { key: string }) => chat.key
}))
vi.mock('./MobileBoardInbox', () => ({ MobileBoardInbox: () => null, useBoardInbox: () => [] }))
vi.mock('./MobileBoardReview', () => ({ MobileWorkReview: () => null }))
vi.mock('./MobileBoardBlocks', () => ({ MobileBoardBlocks: () => null }))
vi.mock('./MobileBoard', () => ({ MobileBoard: () => null }))
vi.mock('./MobileBoardChats', () => ({ BoardChats: () => null }))
vi.mock('./MobileHeadquartersNotice', () => ({ MobileHeadquartersNotice: () => null }))
vi.mock('./MobileHeadquartersOverview', () => ({ MobileHeadquartersOverview: 'Overview' }))
vi.mock('./MobileHeadquartersDetail', () => ({
  MobileHeadquartersDetail: ({ card, children }: { card?: unknown; children: ReactNode }) =>
    card ? children : 'gone'
}))

import { MobileHeadquarters } from './MobileHeadquarters'

const ANSWER = `Report is ready.\n\n${'Every ticket matches the till. '.repeat(18)}Last line.`
const ended: HeadquartersCard = {
  workId: 'chat:a',
  revision: 0,
  room: null,
  project: 'store',
  title: 'Ticket check',
  goal: '',
  origin: 'Chat',
  plan: null,
  lead: 'a',
  worktreeId: 'wt',
  address: null,
  members: ['a'],
  closed: true,
  review: false,
  state: 'idle',
  finished: 0,
  total: 0,
  next: '',
  decision: '',
  at: 1_800_000_000_000,
  questions: [],
  decisions: [],
  stopped: { text: ANSWER, at: 1_800_000_000_000, closed: true }
}
const feed = (cards: HeadquartersCard[]): HqFeedResult => ({
  entries: [],
  sessions: [],
  inbox: [],
  now: ended.at,
  headquarters: { room: null, cards }
})
const sendRequest = vi.fn(async (_method: string, _params?: unknown) => ({
  id: '1',
  ok: true,
  result: { ok: true }
}))
const client = { sendRequest } as unknown as RpcClient
const onRefresh = vi.fn()
const screen = (
  cards: HeadquartersCard[],
  link: string | null = null,
  chats: HqChatWireItem[] = []
) =>
  createElement(MobileHeadquarters, {
    client,
    feed: feed(cards),
    room: null,
    chats,
    search: null,
    now: ended.at,
    initialWorkId: link,
    onOpen: () => {},
    onRefresh,
    onBoard: () => {},
    onSearch: () => {}
  })
const words = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(words).join('')

async function render(cards: HeadquartersCard[], link: string | null = null) {
  let tree!: ReactTestRenderer
  await act(async () => {
    tree = create(screen(cards, link))
  })
  return tree
}
const tap = (tree: ReactTestRenderer) =>
  act(async () => {
    tree.root.findByType('Overview' as never).props.onOpen('chat:a')
  })

beforeEach(() => vi.clearAllMocks())

it('the phone shows the whole last answer of an ended chat', async () => {
  const tree = await render([ended])
  expect(words(tree.root)).not.toContain('Last line.')
  await tap(tree)
  expect(words(tree.root)).toContain(ANSWER)
  expect(words(tree.root)).toContain('Chat closed')
})

it('opening an ended chat on the phone clears its line', async () => {
  const tree = await render([ended])
  expect(sendRequest).not.toHaveBeenCalled()
  await tap(tree)
  expect(sendRequest.mock.calls.map(([method, params]) => [method, params])).toEqual([
    ['hq.stoppedSeen', { sessionId: 'a' }]
  ])
  expect(onRefresh).toHaveBeenCalledTimes(1)
  // The line left the feed; the answer stays while it is read.
  await act(async () => tree.update(screen([])))
  expect(words(tree.root)).toContain(ANSWER)
})

it('a link to an ended chat clears its line once, when the card is read', async () => {
  const tree = await render([], 'chat:a')
  expect(sendRequest).not.toHaveBeenCalled()
  await act(async () => tree.update(screen([ended], 'chat:a')))
  await act(async () => tree.update(screen([], 'chat:a')))
  await act(async () => tree.update(screen([{ ...ended }], 'chat:a')))
  expect(sendRequest).toHaveBeenCalledTimes(1)
  expect(words(tree.root)).toContain(ANSWER)
})

it('the answer of a stopped chat stays while it is read, until the chat works on', async () => {
  const inTab = (group: string) =>
    [{ key: 'a', group, title: 'Ticket check', projectName: 'store', sortAt: 1 }] as never[]
  const stopped = { ...ended, closed: false, stopped: { ...ended.stopped!, closed: false } }
  const tree = await render([stopped])
  await tap(tree)
  await act(async () => tree.update(screen([], null, inTab('done'))))
  expect(words(tree.root)).toContain(ANSWER)
  await act(async () => tree.update(screen([], null, inTab('working'))))
  expect(words(tree.root)).not.toContain('Last line.')
})
