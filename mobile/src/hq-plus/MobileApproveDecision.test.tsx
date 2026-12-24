// Custom build (hq-plus-views): the held message's card on the phone, over a stubbed Mac.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import type { BoardPreview, BoardRequest } from '../../../src/shared/rpc-contract/hq-board-params'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))

import { HqpCardSettling } from './hqp-card-settling'
import { MobileHqPlusCard } from './MobileHqPlusCard'

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const PLACE = '📍 Thread in #acme-hub: Ann'
const HEAD = 'Slack · send message → #acme-hub · in a thread · from «Docs»'
const TEXT = 'Yes, read access until Friday.'

const card = {
  kind: 'card',
  type: 'approve',
  id: 'e-d1',
  title: 'Approve: Reply to Ann',
  body: `${PLACE}\n${HEAD}\n${TEXT}`,
  open: true,
  at: NOW - HOUR,
  room: 'acme',
  project: 'store',
  sessionId: 'chat-a',
  inbox: {
    id: 'i-d1',
    kind: 'outgoing-approval',
    title: 'Approve an outgoing action',
    body: `${PLACE}\n${HEAD}\n${TEXT}`,
    refId: 'd1',
    actions: [
      { id: 'approve', label: 'Approve' },
      { id: 'edit', label: 'Edit' },
      { id: 'reject', label: 'Reject' }
    ],
    createdAt: NOW - HOUR,
    readAt: null
  }
} as unknown as HqPlusCard

const shown: BoardPreview = {
  draftId: 'd1',
  room: 'acme',
  title: HEAD,
  body: TEXT,
  target: '#acme-hub',
  thread: '1700000000.000100',
  editable: true,
  expires: NOW + 180_000,
  token: '1'.repeat(64),
  work: null,
  place: PLACE,
  source: {
    author: 'Ann',
    where: '#acme-hub',
    at: NOW - 2 * HOUR,
    text: 'Can we read the orders until Friday?',
    link: 'https://acme.example/p1'
  },
  move: null,
  threads: [],
  workOptions: null,
  always: null
}

let preview: BoardPreview
let answer: (request: BoardRequest) => unknown
const sent: BoardRequest[] = []
const client = {
  getState: () => 'connected',
  sendRequest: async (_method: string, params: BoardRequest) => {
    sent.push(params)
    return { id: '1', ok: true, result: await answer(params) }
  }
} as unknown as RpcClient

let tree: ReactTestRenderer
const openChat = vi.fn()
const openLink = vi.fn()
const settling = { now: new HqpCardSettling() }
const draw = (over: Partial<HqPlusCard> = {}) =>
  act(async () => {
    const next = createElement(MobileHqPlusCard, {
      card: { ...card, ...over },
      flash: false,
      ctx: {
        client,
        hqPath: null,
        chatOf: () => ({ title: 'Docs' }) as never,
        colorOf: () => null,
        openChat,
        openLink,
        openReport: () => {},
        onChanged: () => {},
        settling: settling.now
      }
    })
    if (tree) {
      tree.update(next)
    } else {
      tree = create(next)
    }
  })
const words = (node: ReactTestInstance | string = tree.root): string =>
  typeof node === 'string' ? node : node.children.map(words).join(' ')
const buttons = () =>
  tree.root
    .findAll((node) => node.type === 'button' || String(node.type) === 'Pressable')
    .map((node) => node.props['aria-label'] ?? node.props.accessibilityLabel ?? words(node).trim())

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  sent.length = 0
  openChat.mockClear()
  openLink.mockClear()
  settling.now = new HqpCardSettling()
  preview = shown
  answer = (request) =>
    request.kind === 'preview' ? { kind: 'preview', preview } : { kind: 'saved' }
  tree = undefined as unknown as ReactTestRenderer
})
afterEach(() => {
  act(() => tree?.unmount())
  vi.useRealTimers()
})

it("the phone approve card says and offers what the Mac's card does", async () => {
  await draw()
  const said = words()
  for (const line of [PLACE, HEAD, 'What came in', 'Can we read the orders until Friday?', TEXT]) {
    expect(said.split(line), line).toHaveLength(2)
  }
  expect(buttons()).toEqual([
    'Open the message',
    'Approve',
    'Edit',
    'Reject',
    'To chat',
    'Tell agent'
  ])
})
