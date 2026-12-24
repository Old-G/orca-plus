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

const mode = vi.hoisted(() => ({ press: 'confirm' as 'one' | 'confirm' }))
vi.mock('./hqp-approve-press', () => ({
  get HQP_APPROVE_PRESS() {
    return mode.press
  }
}))

import { HqpCardSettling } from './hqp-card-settling'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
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
const feed: { now: Partial<HqpFeedContext> } = { now: {} }
const node: { now: unknown } = { now: null }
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
        settling: settling.now,
        ...feed.now
      }
    })
    if (tree) {
      tree.update(next)
    } else {
      tree = create(next, { createNodeMock: () => node.now })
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
  mode.press = 'confirm'
  openChat.mockClear()
  openLink.mockClear()
  settling.now = new HqpCardSettling()
  feed.now = {}
  node.now = null
  preview = shown
  answer = (request) =>
    request.kind === 'preview' ? { kind: 'preview', preview } : { kind: 'saved' }
  tree = undefined as unknown as ReactTestRenderer
})
afterEach(() => {
  act(() => tree?.unmount())
  vi.unstubAllGlobals()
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

const button = (label: string) =>
  tree.root.find(
    (item) => item.type === 'button' && (item.props['aria-label'] ?? words(item).trim()) === label
  )
const press = async (label: string, times = 1) => {
  if (label.startsWith('Confirm: ')) {
    await later(500)
  }
  await act(async () => {
    const { disabled, onClick } = button(label).props
    expect(disabled, label).not.toBe(true)
    for (let n = 0; n < times; n++) {
      onClick()
    }
  })
}
const fields = (label: string) =>
  tree.root.findAll((item) => item.type === 'textarea' && item.props['aria-label'] === label)
const type = (label: string, value: string) =>
  act(async () => fields(label)[0].props.onChange({ target: { value } }))
const later = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const replies = () => sent.flatMap((call) => (call.kind === 'decide' ? [call.reply] : []))
const looks = () => sent.filter((call) => call.kind === 'preview').length
const decided = (next: (nth: number) => unknown) => {
  let nth = 0
  answer = (request) => (request.kind === 'preview' ? { kind: 'preview', preview } : next(nth++))
}
const CONFIRM = 'Confirm: Approve'
const MIN = 60_000

it('two quick taps on Approve send nothing: the second press is another button under the row', async () => {
  await draw()
  await press('Approve', 2)
  expect(replies()).toEqual([])
  expect(button('Approve').props.disabled).toBe(true)
  expect(buttons().indexOf(CONFIRM)).toBeGreaterThan(buttons().indexOf('To chat'))
  await press('Back')
  expect(buttons()).not.toContain(CONFIRM)
  await press('Approve')
  await press(CONFIRM, 2)
  expect(replies()).toEqual([{ action: 'approve' }])
})

it('a worn-out pass is renewed once, and only for the message that was on the screen', async () => {
  await draw()
  decided((nth) => {
    preview = { ...shown, token: '2'.repeat(64) }
    return nth === 0 ? { kind: 'changed' } : { kind: 'saved' }
  })
  await press('Approve')
  await press(CONFIRM)
  expect(sent.flatMap((call) => (call.kind === 'decide' ? [call.token[0]] : []))).toEqual([
    '1',
    '2'
  ])
})

it.each([
  ['its text', { body: 'Yes, write access too.' }],
  ['its place', { place: '📍 DM: Bob' }],
  ['the thread it may go into', { threads: [{ ts: '1700000009.000100', at: NOW, said: 'x' }] }]
])('an approval is not sent again when %s is another by then', async (_what, over) => {
  await draw()
  decided(() => {
    preview = { ...shown, ...over, token: '2'.repeat(64) }
    return { kind: 'changed' }
  })
  await press('Approve')
  await press(CONFIRM)
  expect(replies()).toHaveLength(1)
  expect(words()).toContain('The card changed.')
})

it('a rejection goes through when only the choices around the message changed', async () => {
  await draw()
  decided((nth) => {
    preview = { ...shown, threads: [{ ts: '1700000009.000100', at: NOW, said: 'x' }] }
    return nth === 0 ? { kind: 'changed' } : { kind: 'saved' }
  })
  await press('Reject')
  expect(replies()).toEqual([{ action: 'reject' }, { action: 'reject' }])
})

it('a decision whose answer was lost is never sent again by itself', async () => {
  await draw()
  decided(() => {
    throw new Error('Request timed out')
  })
  await press('Approve')
  await press(CONFIRM)
  await later(5 * MIN)
  expect(replies()).toHaveLength(1)
  expect(words()).toContain('Decision unconfirmed.')
})

it('only what the Mac offered goes with an approval', async () => {
  preview = {
    ...shown,
    threads: [{ ts: '1700000009.000100', at: NOW, said: 'Orders' }],
    workOptions: {
      current: 'work-aaaa',
      suggested: false,
      choices: [
        { id: 'work-aaaa', title: 'Docs', why: '' },
        { id: 'work-bbbb', title: 'Till', why: '' }
      ]
    },
    always: { targetName: 'Ann' },
    move: { to: 'clickup', task: { id: 'ACME-1', url: null, name: 'Access' } }
  }
  settling.now.of({ ...card }, client).keep({ always: true, threadTs: 'gone', workId: 'gone' })
  await draw()
  await press('Orders')
  await press('Till')
  await press('Approve')
  decided(() => ({ kind: 'denied' }))
  await press(CONFIRM)
  await press('Ask in ACME-1 instead')
  await press('Confirm: Ask in ACME-1 instead')
  const picked = { threadTs: '1700000009.000100', workId: 'work-bbbb' }
  expect(replies()).toEqual([
    { action: 'approve', choice: picked },
    { action: 'approve', choice: { ...picked, moveTo: 'clickup' } }
  ])
})

it('an answer whose thread is no longer offered does not go to the whole channel at once', async () => {
  const [ts, said] = ['1700000009.000100', 'Orders']
  preview = { ...shown, threads: [{ ts, at: NOW, said }] }
  await draw()
  await press(said)
  preview = { ...shown, threads: [] }
  await later(150_000)
  expect(words()).toContain('The card changed.')
  await press('Approve')
  expect(buttons()).not.toContain(CONFIRM)
  expect(words()).not.toContain('The card changed.')
  await press('Approve')
  await press(CONFIRM)
  expect(replies()).toEqual([{ action: 'approve' }])
})

it('a double tap does not confirm: the confirmation takes no press as it comes up', async () => {
  await draw()
  await press('Approve')
  await act(async () => button(CONFIRM).props.onClick())
  expect(replies()).toEqual([])
  await press(CONFIRM)
  expect(replies()).toEqual([{ action: 'approve' }])
})

it('an emptied text goes nowhere, to the task either', async () => {
  preview = { ...shown, move: { to: 'clickup', task: { id: 'ACME-1', url: null, name: 'Access' } } }
  await draw()
  await press('Edit')
  await type('Text to send', ' ')
  await press('Ask in ACME-1 instead')
  expect(buttons().join()).not.toContain('Confirm')
  expect(replies()).toEqual([])
})

it('a refusal for want of the permission is not said once the Mac shows the message', async () => {
  await draw()
  decided(() => ({ kind: 'denied' }))
  await press('Approve')
  await press(CONFIRM)
  await draw()
  expect(button('Approve').props.disabled).toBe(false)
  expect(words()).not.toContain('allow Board approvals')
})

it('a confirmation is dropped when the message under it becomes another', async () => {
  await draw()
  await press('Approve')
  preview = { ...shown, body: 'Yes, write access too.' }
  await later(150_000)
  expect(words()).toContain('Yes, write access too.')
  expect(buttons()).not.toContain(CONFIRM)
  expect(words()).toContain('The card changed.')
})

it('an edit of a text the agent has rewritten since is not sent', async () => {
  await draw()
  await press('Edit')
  await type('Text to send', 'Yes, until Monday.')
  preview = { ...shown, body: 'Yes, write access too.' }
  await later(150_000)
  expect(fields('Text to send')).toHaveLength(0)
  expect(words()).toContain('Yes, write access too.')
  expect(buttons()).toContain('Approve')
})

it('a fresh look with new choices leaves the field being typed in as it is', async () => {
  await draw()
  await press('Edit')
  await type('Text to send', 'Yes, until Monday.')
  const [field] = fields('Text to send')
  preview = { ...shown, threads: [{ ts: '1700000009.000100', at: NOW, said: 'Orders' }] }
  await later(150_000)
  expect(buttons()).toContain('Orders')
  expect(fields('Text to send')[0]).toBe(field)
  expect(field.props.value).toBe('Yes, until Monday.')
})

it('a refusal keeps the edit and the words for the agent, on the card drawn anew too', async () => {
  await draw()
  await type('Tell agent', 'shorter')
  await press('Edit')
  await type('Text to send', 'Yes, until Monday.')
  await press('Send edited')
  decided(() => ({ kind: 'denied' }))
  await press('Confirm: Send edited')
  act(() => tree.unmount())
  tree = undefined as unknown as ReactTestRenderer
  await draw()
  expect(fields('Text to send')[0].props.value).toBe('Yes, until Monday.')
  expect(fields('Tell agent')[0].props.value).toBe('shorter')
  decided(() => ({ kind: 'saved' }))
  await press('Tell agent')
  expect(replies().at(-1)).toEqual({ action: 'revise', note: 'shorter' })
})

it('the Mac is asked only for a card in sight, again before its pass ends and sooner after a failure', async () => {
  let see: (seen: { isIntersecting: boolean }[]) => void = () => {}
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(on: typeof see) {
        see = on
      }
      observe() {}
      disconnect() {}
    }
  )
  node.now = {}
  await draw()
  await later(10 * MIN)
  expect(looks()).toBe(0)
  await act(async () => see([{ isIntersecting: true }]))
  expect(looks()).toBe(1)
  await later(149_000)
  expect(looks()).toBe(1)
  answer = () => {
    throw new Error('down')
  }
  await later(1000)
  expect(looks()).toBe(2)
  // The last look stays on the screen.
  expect(words()).toContain('Can we read the orders until Friday?')
  await later(30_000)
  expect(looks()).toBe(3)
  await act(async () => see([{ isIntersecting: false }]))
  await later(10 * MIN)
  expect(looks()).toBe(3)
})

it.each([
  ['too long for the phone', { kind: 'changed', why: 'mac-only' }, 'Open it on the Mac.'],
  ['already decided', { kind: 'changed' }, 'No longer waiting'],
  ['not allowed on this phone', { kind: 'denied' }, 'allow Board approvals']
])(
  'a message %s says so, cannot be decided and is not asked for again',
  async (_what, result, said) => {
    answer = () => result
    await draw()
    expect(words()).toContain(said)
    expect(button('Approve').props.disabled).toBe(true)
    await later(10 * MIN)
    expect(looks()).toBe(1)
  }
)

it('on the Board the missing permission is said by the Board, not by the card', async () => {
  answer = () => ({ kind: 'denied' })
  feed.now = { outbox: { listed: new Set(['d1']) } }
  await draw()
  expect(words()).not.toContain('allow Board approvals')
})

it('a message pressed in one view cannot be pressed again in another', async () => {
  const lock = settling.now
  const line = lock.ofHeld('d1', client)
  const row = { ...card, id: 'e-d1', inbox: null, entry: { refKind: 'draft', refId: 'd1' } }
  expect(lock.of(card, client).begin()).toBe(true)
  expect(line.begin()).toBe(false)
  expect(lock.heldHidden('d1')).toBe(true)
  expect(lock.hidden(row as unknown as HqPlusCard)).toBe(true)
  expect(lock.heldHidden('d2')).toBe(false)

  const ask = { id: 'i-2', kind: 'hq-intake', createdAt: NOW }
  const talk = {
    ...card,
    type: 'conversation',
    id: 'c-1',
    inbox: ask,
    conversation: { parts: [{}, {}] }
  } as unknown as HqPlusCard
  const single = { ...card, type: 'reply', id: 'inbox:i-2', inbox: ask } as unknown as HqPlusCard
  const other = { ...single, id: 'inbox:i-1', inbox: { ...ask, id: 'i-1' } } as HqPlusCard
  const hold = lock.of(talk, client)
  hold.begin()
  expect(lock.hidden(single)).toBe(true)
  expect(lock.hidden(other)).toBe(false)
  hold.end(null)
  expect(lock.hidden(single)).toBe(true)
  // Its other part is an ask of its own.
  expect(lock.hidden({ ...talk, inbox: other.inbox } as HqPlusCard)).toBe(false)
})

it('a part decided on its own card leaves the rest of its talk in sight', () => {
  const lock = settling.now
  const ask = { id: 'i-2', kind: 'hq-intake', createdAt: NOW }
  const single = { ...card, type: 'reply', id: 'inbox:i-2', inbox: ask } as unknown as HqPlusCard
  const talk = (parts: number) =>
    ({
      ...single,
      type: 'conversation',
      id: 'c-1',
      conversation: { parts: Array.from({ length: parts }, () => ({})) }
    }) as unknown as HqPlusCard
  lock.of(single, client).begin()
  expect(lock.hidden(talk(2))).toBe(false)
  expect(lock.hidden(talk(1))).toBe(true)
})

it('a newer message in an answered talk is shown at once', () => {
  const lock = settling.now
  const talk = {
    ...card,
    type: 'conversation',
    id: 'c-1',
    inbox: { id: 'i-2', kind: 'hq-intake', createdAt: NOW },
    conversation: { parts: [{}] }
  } as unknown as HqPlusCard
  const hold = lock.of(talk, client)
  hold.begin()
  hold.end(null)
  expect(lock.hidden(talk)).toBe(true)
  expect(lock.hidden({ ...talk, at: talk.at + 1 })).toBe(false)
})

it('one press sends at once, and a second tap sends nothing more', async () => {
  mode.press = 'one'
  await draw()
  await press('Approve', 2)
  await later(5 * MIN)
  expect(replies()).toEqual([{ action: 'approve' }])
})

const task = (id: string) => ({ to: 'clickup' as const, task: { id, url: null, name: 'Access' } })
it.each<[string, Partial<BoardPreview>, string]>([
  ['its text', { body: 'Yes, write access too.' }, 'Approve'],
  ['its place', { place: '📍 DM: Bob' }, 'Approve'],
  ['what came in', { source: { ...shown.source!, author: 'Bob' } }, 'Approve'],
  ['the task it may go to', { move: task('ACME-2') }, 'Ask in ACME-2 instead']
])('one press sends nothing when %s changed; the next one does', async (_what, over, label) => {
  mode.press = 'one'
  preview = { ...shown, move: task('ACME-1') }
  await draw()
  preview = { ...preview, ...over }
  await later(150_000)
  expect(words()).toContain('The card changed.')
  await press(label)
  expect(replies()).toEqual([])
  await press(label)
  expect(replies()).toHaveLength(1)
})

it('typing on is not a look at a place that changed around the field', async () => {
  mode.press = 'one'
  await draw()
  await press('Edit')
  await type('Text to send', 'Yes, until')
  preview = { ...shown, place: '📍 DM: Bob' }
  await later(150_000)
  await type('Text to send', 'Yes, until Monday.')
  await press('Send edited')
  expect(replies()).toEqual([])
  await press('Send edited')
  expect(replies()).toEqual([{ action: 'edit', text: 'Yes, until Monday.' }])
})

it('one press never sends to the whole channel for a thread that is gone, after a refusal too', async () => {
  mode.press = 'one'
  preview = { ...shown, threads: [{ ts: '1700000009.000100', at: NOW, said: 'Orders' }] }
  await draw()
  await press('Orders')
  decided(() => ({ kind: 'denied' }))
  await press('Approve')
  expect(replies()).toHaveLength(1)
  preview = { ...shown, threads: [] }
  await later(150_000)
  expect(words()).toContain('The card changed.')
  await press('Approve')
  expect(replies()).toHaveLength(1)
})

it('a change is told on a card drawn anew too, until a press has seen it', async () => {
  mode.press = 'one'
  await draw()
  act(() => tree.unmount())
  tree = undefined as unknown as ReactTestRenderer
  preview = { ...shown, body: 'Yes, write access too.' }
  await draw()
  expect(words()).toContain('The card changed.')
  await press('Approve')
  expect(replies()).toEqual([])
  expect(words()).toContain('The card changed.')
  await press('Approve')
  expect(replies()).toEqual([{ action: 'approve' }])
})

it('a message decided meanwhile is said to be decided, not changed', async () => {
  await draw()
  answer = () => ({ kind: 'changed' })
  await later(150_000)
  expect(words()).toContain('No longer waiting')
  expect(words()).not.toContain('The card changed.')
})
