import { createElement, useState, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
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
const motion = vi.hoisted(() => ({
  reduced: true,
  /** The motions asked for: where to, for how long, and how to end each. */
  runs: [] as { to: number; duration: number; end: (finished: boolean) => void }[]
}))
vi.mock('../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => motion.reduced
}))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' },
  Easing: { bezier: () => (t: number) => t },
  runOnJS: (call: unknown) => call,
  useAnimatedStyle: (style: () => object) => style(),
  useSharedValue: (value: number) => useState(() => ({ value }))[0],
  withTiming: (to: number, { duration }: { duration: number }, end: (done: boolean) => void) => {
    motion.runs.push({ to, duration, end })
    return to
  }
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

beforeEach(() => {
  motion.reduced = true
  motion.runs = []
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
            layout: { height: props.numberOfLines ? props.numberOfLines * 16 : whole }
          }
        })
      )
    )

  const folded = measured().filter((node) => node.props.numberOfLines)
  expect(folded.map((node) => node.props.numberOfLines)).toEqual([1, 1])
  expect(words(folded[1])).toMatch(/^The load test passed\./)
  expect(toggles()).toHaveLength(0)
  layOut(16)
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
  // The button keeps the focus: it stays before the lines are measured again.
  expect(toggles()).toHaveLength(1)

  // The summary is the newest answer: two lines of it.
  act(() => renderer.update(board(row({ newer: null, summaryItemId: undefined }))))
  expect(
    measured().flatMap((node) => (node.props.numberOfLines ? [node.props.numberOfLines] : []))
  ).toEqual([2])

  // «Your move» under the lead: one line of the summary, and the answer it hides is behind the button.
  act(() => renderer.update(board(row({ summary: 'Two of three done.', ask: 'Which rate?' }))))
  layOut(16)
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

type Style = Record<string, unknown>
const flat = (style: unknown): Style =>
  Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : ((style || {}) as Style)
const boardOf = (lead: HqBoardRow) =>
  createElement(MobileBoard, {
    wire: wire(lead),
    room: null,
    search: null,
    chats: [{ key: 'lead', sessionId: 'session' } as HqChatWireItem],
    now: AT,
    loading: false,
    client: Object.create(null) as RpcClient,
    onOpen: vi.fn(),
    onRefresh: vi.fn()
  })
const mount = (lead: HqBoardRow) => {
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(boardOf(lead))
  })
  return {
    renderer,
    all: (type: string) => renderer.root.findAll((node) => String(node.type) === type)
  }
}

it('the lines under a lead sit in one small tight block', () => {
  for (const [over, count] of [
    [{}, 2],
    [{ ask: 'Which rate?' }, 2]
  ] as const) {
    const { renderer, all } = mount(row(over))
    const lines = all('Text').filter(
      (node) => node.props.numberOfLines && flat(node.props.style).lineHeight === 16
    )
    expect(lines).toHaveLength(count)
    for (const line of lines) {
      const style = flat(line.props.style)
      expect(style).toMatchObject({ fontSize: 12, lineHeight: 16 })
      expect(Number(style.paddingTop ?? 0) + Number(style.marginTop ?? 0)).toBeLessThanOrEqual(2)
      // Nothing between a line and the row's button spreads its children, but the row's own 4 px.
      const gaps: unknown[] = []
      for (let node = line.parent; node && String(node.type) !== 'Pressable'; node = node.parent) {
        gaps.push(flat(node.props.style).gap)
      }
      expect(gaps.filter(Boolean)).toEqual([])
    }
    act(() => renderer.unmount())
  }
})

it('a lead row opens and closes with one height motion', async () => {
  motion.reduced = false
  chat.items = [say('summary', SUMMARY, AT - MINUTE), say('answer', ANSWER, AT)]
  const { renderer, all } = mount(row({}))
  const toggle = () =>
    all('Pressable').find((node) => /^Show (all|less)/.test(node.props.accessibilityLabel ?? ''))!
  const boxes = () =>
    all('AnimatedView').filter((node) => flat(node.props.style).overflow === 'hidden')
  const layOut = (height: number, box: ReactTestInstance) =>
    act(() =>
      box
        .find((node) => String(node.type) === 'View' && !!node.props.onLayout)
        .props.onLayout({ nativeEvent: { layout: { height } } })
    )
  const drawn = () =>
    boxes().map((box) => [
      box.findAll((node) => String(node.type) === 'Markdown').length > 0 ? 'whole' : 'lines',
      box.props.accessibilityElementsHidden ? 'hidden' : 'read'
    ])
  act(() =>
    all('Text')
      .filter((node) => node.props.onLayout)
      .forEach(({ props }) =>
        props.onLayout({ nativeEvent: { layout: { height: props.numberOfLines ? 16 : 160 } } })
      )
  )
  layOut(32, boxes()[0])

  // Nothing moves while the text is read, nor until it is laid out.
  await act(async () => toggle().props.onPress())
  const opening = [
    ['lines', 'hidden'],
    ['whole', 'read']
  ]
  const closing = [
    ['lines', 'read'],
    ['whole', 'hidden']
  ]
  expect(drawn()).toEqual(opening)
  expect(boxes().map((box) => flat(box.props.style).height)).toEqual([32, 0])
  // In flow, a phone would measure the text by its box: no height, so nothing to open to.
  const texts = boxes().map((box) =>
    box.find(
      (node) => !!node.props.onLayout && !node.props.numberOfLines && String(node.type) === 'View'
    )
  )
  expect(texts.map((node) => flat(node.props.style).position)).toEqual(['absolute', 'absolute'])
  expect(motion.runs).toHaveLength(0)
  layOut(300, boxes()[1])
  expect(motion.runs.map(({ to, duration }) => [to, duration])).toEqual([[1, 180]])

  // A quick second press turns it round; the way it left does not end the new one.
  act(() => toggle().props.onPress())
  expect(motion.runs.map(({ to }) => to)).toEqual([1, 0])
  // Its end may even be on the way already.
  act(() => motion.runs[0].end(true))
  expect(drawn()).toEqual(closing)
  // And a third press, at once: the text is at hand, so it does not wait for the read.
  act(() => toggle().props.onPress())
  expect(drawn()).toEqual(opening)
  expect(motion.runs.map(({ to }) => to)).toEqual([1, 0, 1])
  await act(async () => {})
  act(() => toggle().props.onPress())
  act(() => motion.runs[3].end(true))
  expect(drawn()).toEqual([['lines', 'read']])
  motion.runs = []

  await act(async () => toggle().props.onPress())
  layOut(300, boxes()[1])
  act(() => motion.runs[0].end(true))
  expect(drawn()).toEqual([['whole', 'read']])
  act(() => toggle().props.onPress())
  expect(drawn()).toEqual(closing)
  expect(motion.runs).toHaveLength(1)
  layOut(32, boxes()[0])
  act(() => motion.runs[1].end(true))
  expect(drawn()).toEqual([['lines', 'read']])
  act(() => renderer.unmount())
})
