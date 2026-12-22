import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { HqBoardRow, HqBoardWire } from '../../../src/shared/hq-board-wire'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

vi.mock('react-native', () => ({
  FlatList: ({
    data,
    renderItem
  }: {
    data: unknown[]
    renderItem: (entry: { item: unknown }) => ReactNode
  }) => data.map((item) => renderItem({ item })),
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios' }
}))
vi.mock('../components/markdown/MobileMarkdown', () => ({ MobileMarkdown: 'Markdown' }))
vi.mock('./hq-plus-phone-feed', () => ({
  hqPlusPhoneChatSession: (chat: HqChatWireItem) => chat.sessionId
}))
const chat = vi.hoisted(() => ({ items: [] as { itemId: string }[] }))
vi.mock('../session/native-chat/agent-session/mobile-structured-agent-session-rpc', () => ({
  callAgentSession: async () => ({
    ok: true,
    page: { items: chat.items, hasOlder: false, window: { nextCursor: null } }
  })
}))
vi.mock('../session/native-chat/transcript/projection/mobile-native-chat-item-read', () => ({
  readMobileNativeChatItem: async (_source: unknown, id: string) =>
    chat.items.find((item) => item.itemId === id) ?? null
}))

import { MobileBoard } from './MobileBoard'

const AT = new Date().setHours(23, 11, 0, 0)
const MINUTE = 60_000
const say = (itemId: string, text: string, at: number) => ({
  itemId,
  observedAt: at,
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }], completedAt: at }
})
const SUMMARY = `Refunds are live.\n\n- the staging run is green\n- ${'more '.repeat(400)}`.trim()
const ANSWER = `The load test passed.\n\n${'All green. '.repeat(90)}`.trim()

const row = (over: Partial<HqBoardRow>): HqBoardRow => ({
  key: 'lead',
  lead: true,
  depth: 0,
  name: 'Checkout',
  project: 'store',
  letters: 'ST',
  color: null,
  status: null,
  last: '',
  summary: SUMMARY.slice(0, 1200),
  newer: { at: AT, text: ANSWER.slice(0, 400) },
  summaryItemId: 'summary',
  wait: null,
  ask: null,
  mr: '!12',
  at: 0,
  ...over
})
const wire = (lead: HqBoardRow): HqBoardWire => ({
  computedAt: AT,
  rooms: [
    {
      room: null,
      active: [
        {
          key: 'store',
          slug: 'store',
          name: 'Store',
          runs: [{ key: 'run', title: '', count: '', rows: [lead] }]
        }
      ],
      other: [],
      loose: []
    }
  ]
})

it('a lead row opens its full summary and newest answer in place', async () => {
  chat.items = [say('summary', SUMMARY, AT - MINUTE), say('answer', ANSWER, AT)]
  const onOpen = vi.fn()
  // Why: the reads are mocked; only the client's identity reaches them.
  const client: RpcClient = Object.create(null)
  const board = (lead: HqBoardRow) =>
    createElement(MobileBoard, {
      wire: wire(lead),
      room: null,
      search: null,
      chats: [{ key: 'lead', sessionId: 'session' } as HqChatWireItem],
      now: AT,
      loading: false,
      client,
      onOpen,
      onRefresh: vi.fn()
    })
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(board(row({})))
  })
  const all = (type: string) => renderer.root.findAll((node) => String(node.type) === type)
  const words = (node: ReactTestInstance): string =>
    node.children.map((child) => (typeof child === 'string' ? child : words(child))).join('')
  const toggles = () =>
    all('Pressable').filter((node) =>
      /^Show (all|less)/.test(String(node.props.accessibilityLabel))
    )
  const measured = () => all('Text').filter((node) => node.props.onLayout)
  const layOut = (whole: number) =>
    act(() =>
      measured().forEach(({ props }) =>
        props.onLayout({
          nativeEvent: {
            layout: { height: props.numberOfLines ? props.numberOfLines * 18 : whole }
          }
        })
      )
    )

  const folded = measured().filter((node) => node.props.numberOfLines)
  expect(folded.map((node) => node.props.numberOfLines)).toEqual([1, 1])
  expect(words(folded[1])).toMatch(/^The load test passed\./)
  expect(toggles()).toHaveLength(0)
  layOut(18)
  expect(toggles()).toHaveLength(0)
  layOut(180)
  expect(toggles()).toHaveLength(1)
  // Beside the row's own button, not inside it.
  for (let node = toggles()[0].parent; node; node = node.parent) {
    expect(String(node.type)).not.toBe('Pressable')
  }

  await act(async () => toggles()[0].props.onPress())
  const text = () => all('Markdown').map((node) => node.props.content)
  expect(text()).toEqual([SUMMARY, ANSWER])
  const labels = all('Text').map(words)
  expect(labels).toEqual(expect.arrayContaining(['Summary · 23:10', 'New · 23:11', 'Show less']))
  expect(measured()).toHaveLength(0)
  expect(onOpen).not.toHaveBeenCalled()

  // The next board poll leaves it open.
  act(() => renderer.update(board(row({ status: { label: 'WORKING', tone: 'working' } }))))
  expect(text()).toEqual([SUMMARY, ANSWER])
  // A lead whose summary is gone can still be folded.
  act(() => renderer.update(board(row({ summary: null, newer: null }))))
  expect(toggles()).toHaveLength(1)
  act(() => toggles()[0].props.onPress())
  expect(text()).toEqual([])

  // The read that update began ends on a closed row.
  await act(async () => {})

  // An older Mac does not name the summary: both texts of the board stay, not the newest answer alone.
  act(() => renderer.update(board(row({ summaryItemId: undefined }))))
  layOut(180)
  await act(async () => toggles()[0].props.onPress())
  expect(text()).toEqual([SUMMARY.slice(0, 1200), ANSWER.slice(0, 400)])
  act(() => toggles()[0].props.onPress())

  // The summary is the newest answer: two lines of it.
  act(() => renderer.update(board(row({ newer: null, summaryItemId: undefined }))))
  expect(
    measured().flatMap((node) => (node.props.numberOfLines ? [node.props.numberOfLines] : []))
  ).toEqual([2])

  // «Your move» under the lead: one line of the summary, and the answer it hides is behind the button.
  act(() => renderer.update(board(row({ summary: 'Two of three done.', ask: 'Which rate?' }))))
  layOut(18)
  const clamped = all('Text').filter(
    (node) => node.props.numberOfLines && /^(Two of|The load|Your move)/.test(words(node))
  )
  expect(clamped.map((node) => [words(node), node.props.numberOfLines])).toEqual([
    ['Two of three done.', 1],
    ['Your move · Which rate?', 2]
  ])
  expect(toggles()).toHaveLength(1)
  act(() => renderer.unmount())
})
