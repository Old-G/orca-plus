// Custom build (hq-phone-press): Send via HQ, To chat and Fix now on the phone; only the Mac is a stub.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))

import { HqpCardSettling, HQP_UNCONFIRMED } from './hqp-card-settling'
import { MobileHqPlusCard } from './MobileHqPlusCard'

const NOW = 1_800_000_000_000
const PRESS = 'hqProjects.pressCardOnDesktop'

const cardOf = (over: Record<string, unknown>) =>
  ({
    kind: 'card',
    at: NOW,
    room: 'acme',
    project: 'store',
    address: null,
    sessionId: null,
    type: 'move',
    title: 'Which price goes on the page?',
    body: 'Two prices are saved.',
    open: true,
    done: null,
    job: null,
    inbox: null,
    report: null,
    entry: null,
    ...over
  }) as unknown as HqPlusCard
const bell = (over: Record<string, unknown>) => ({
  id: 'b1',
  kind: 'agent-turn',
  title: 'Turn finished',
  body: null,
  urgency: 'normal',
  refKind: null,
  refId: null,
  actions: [],
  createdAt: NOW,
  readAt: null,
  doneAt: null,
  doneAction: null,
  ...over
})
const QUESTION = cardOf({ id: 'inbox:b1', inbox: bell({}) })
const CODEX = cardOf({
  id: 'inbox:b2',
  type: 'report',
  title: 'Codex review',
  inbox: bell({ id: 'b2', kind: 'hq-report', refId: 'updates/codex-review-2027-01-15.md' })
})
const DRAFT = cardOf({
  id: 'e4',
  type: 'approve',
  title: 'Approve: message → #acme',
  entry: {
    id: 'e4',
    source: 'approve-gate',
    sessionId: null,
    status: 'open',
    title: 'Approve: message → #acme',
    refKind: 'draft',
    refId: 'd1',
    links: []
  }
})
const HELD = cardOf({
  id: 'inbox:b3',
  type: 'approve',
  title: 'Approve: message → #acme',
  inbox: bell({ id: 'b3', kind: 'outgoing-approval', refId: 'd3', body: 'Hello' })
})

const look = (over = {}) => ({
  draftId: 'd1',
  room: null,
  title: 'message → #acme',
  body: 'The new price is live',
  target: '',
  thread: null,
  editable: false,
  expires: NOW + 180_000,
  token: '1'.repeat(64),
  work: null,
  ask: { kind: 'draft', chat: false },
  ...over
})

let ask: () => unknown
let mac: () => unknown
let link: 'connected' | 'reconnecting'
let known: { title: string } | null
let calls: { method: string; params: Record<string, unknown>; options?: SendRequestOptions }[]
let settling: HqpCardSettling
let tree: ReactTestRenderer | undefined
const openChat = vi.fn()
const onChanged = vi.fn()

const refusal = (code: string, message: string) => ({ refused: { code, message } })
const client = {
  getState: () => link,
  onStateChange: () => () => {},
  sendRequest: async (
    method: string,
    params: Record<string, unknown>,
    options?: SendRequestOptions
  ) => {
    if (link !== 'connected' && options?.failWhenDisconnected) {
      throw new Error(`Not connected: ${method}`)
    }
    calls.push({ method, params, options })
    if (method === PRESS) {
      const said = await mac()
      return said && typeof said === 'object' && 'refused' in said
        ? { id: '1', ok: false, error: said.refused }
        : { id: '1', ok: true, result: said }
    }
    return { id: '1', ok: true, result: method === 'hq.boardReview' ? await ask() : { ok: false } }
  }
} as unknown as RpcClient

const draw = (card: HqPlusCard, key: string = card.id, chatRow = false) =>
  act(async () => {
    const next = createElement(MobileHqPlusCard, {
      key,
      chatRow,
      card,
      flash: false,
      ctx: {
        client,
        hqPath: '/Users/me/HQ',
        chatOf: () => known as never,
        colorOf: () => null,
        openChat,
        openLink: () => {},
        openReport: () => {},
        onChanged,
        settling
      }
    })
    if (tree) {
      tree.update(next)
    } else {
      tree = create(next)
    }
  })
const leave = () => {
  act(() => tree?.unmount())
  tree = undefined
}
const words = (node: ReactTestInstance | string = tree!.root): string =>
  typeof node === 'string' ? node : node.children.map(words).join(' ')
const all = () => tree!.root.findAll((node) => node.type === 'button')
const labelOf = (node: ReactTestInstance) => node.props['aria-label'] ?? words(node).trim()
const labels = () => all().map(labelOf)
const button = (label: string) => all().find((node) => labelOf(node) === label)!
const press = (label: string, times = 1) =>
  act(async () => {
    const { disabled, onClick } = button(label).props
    expect(disabled, label).not.toBe(true)
    for (let n = 0; n < times; n++) {
      onClick({ detail: 1 })
    }
  })
const pressed = () => calls.filter(({ method }) => method === PRESS).map(({ params }) => params)

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  settling = new HqpCardSettling()
  link = 'connected'
  known = null
  calls = []
  ask = () => ({ kind: 'preview', preview: look() })
  mac = () => ({ ok: true })
  openChat.mockReset()
  onChanged.mockReset()
})
afterEach(() => {
  leave()
  vi.useRealTimers()
})

const SEND = {
  press: 'send',
  card: 'e4',
  draftId: 'd1',
  token: '1'.repeat(64),
  expires: NOW + 180_000
}
const CASES: [string, HqPlusCard, Record<string, unknown>][] = [
  ['Send via HQ', DRAFT, SEND],
  ['To chat', DRAFT, { press: 'to-chat', card: 'e4' }],
  ['To chat', QUESTION, { press: 'to-chat', card: 'inbox:b1' }],
  ['To chat', HELD, { press: 'to-chat', card: 'inbox:b3' }],
  ['Fix now', CODEX, { press: 'fix-now', card: 'inbox:b2' }]
]

it.each(CASES)('%s goes to the Mac once, and outwaits it: %#', async (label, card, sent) => {
  mac = () => new Promise(() => {})
  await draw(card)
  await press(label, 2)
  expect(pressed()).toEqual([sent])
  expect(calls.find(({ method }) => method === PRESS)?.options).toMatchObject({
    failWhenDisconnected: true,
    timeoutMs: 180_000
  })
})

it.each(CASES)('%s without a link sends nothing, then or later: %#', async (label, card) => {
  await draw(card)
  link = 'reconnecting'
  await press(label)
  link = 'connected'
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(pressed()).toEqual([])
  expect(words()).toContain('Not sent: no connection to your Mac.')
})

const FAILURES: [() => unknown, string][] = [
  [() => ({ ok: false, error: '2 of 3 fixed: store is busy' }), '2 of 3 fixed: store is busy'],
  [
    () => {
      throw markRpcDeliveryUnknown(new Error('Connection closed'))
    },
    'Unconfirmed: no answer from your Mac.'
  ],
  [() => refusal('method_not_found', 'Unknown method'), 'Update Orca+ on the Mac'],
  [() => refusal('forbidden', 'Not available to mobile clients'), 'Update Orca+ on the Mac']
]
it.each(
  CASES.flatMap(([label, card]) =>
    FAILURES.map(([answer, said]) => ({ label, card, said, answer }))
  )
)('$label that did not go through keeps the card: $said', async ({ label, card, said, answer }) => {
  mac = answer
  await draw(card)
  await press(label)
  expect(words()).toContain(said)
  expect(settling.hidden(card)).toBe(false)
  expect(pressed()).toHaveLength(1)
  expect(calls.map(({ method }) => method)).not.toContain('hqProjects.runBellActionOnDesktop')
})

it.each([
  ['Send via HQ', DRAFT],
  ['Fix now', CODEX]
])('%s that went through takes the card away', async (label, card) => {
  await draw(card)
  await press(label)
  expect(settling.hidden(card)).toBe(true)
  expect(onChanged).toHaveBeenCalled()
})

it('offers a draft the Mac’s buttons in the Mac’s order', async () => {
  await draw(DRAFT)
  expect(labels()).toEqual(['Send via HQ', 'Not needed', 'To chat'])
  expect(words()).not.toContain('on the Mac')
})

it('To chat opens a chat the phone has here, and asks the Mac nothing', async () => {
  known = { title: 'Docs' }
  for (const card of [QUESTION, DRAFT, HELD]) {
    await draw(card)
    await press('To chat')
  }
  expect(openChat).toHaveBeenCalledTimes(3)
  expect(pressed()).toEqual([])
})

it('To chat decides nothing: the card stays, says where the chat is, and can be answered meanwhile', async () => {
  let done = (_said: unknown): void => {}
  mac = () => new Promise((resolve) => (done = resolve))
  await draw(QUESTION)
  await press('To chat')
  expect(button('Got it').props.disabled).not.toBe(true)
  await act(async () => done({ ok: true }))
  expect(words()).toContain('The chat is open on the Mac.')
  expect(settling.hidden(QUESTION)).toBe(false)
})

it.each([
  ['a question', QUESTION],
  ['a draft', DRAFT]
])('To chat on %s, left and opened again, is one press and keeps its answer', async (_, card) => {
  let done = (_said: unknown): void => {}
  mac = () => new Promise((resolve) => (done = resolve))
  await draw(card)
  await press('To chat')
  leave()
  await draw(card)
  await act(async () => all().at(-1)!.props.onClick({ detail: 1 }))
  expect(pressed()).toHaveLength(1)
  await act(async () => done({ ok: false, error: 'That workspace is not open in Orca' }))
  expect(words()).toContain('That workspace is not open in Orca')
})

const TALK = cardOf({
  id: 'conv:k1',
  type: 'conversation',
  address: 'store/docs',
  inbox: bell({}),
  conversation: { key: 'k1', parts: [QUESTION, cardOf({ id: 'e9' })], messages: [] }
})
it.each([
  ['a draft', DRAFT],
  ['a report', CODEX],
  ['a held message', HELD],
  ['a conversation', TALK]
])('an old «To chat» failure on %s does not stay over a later decision', async (_, card) => {
  await draw(card)
  link = 'reconnecting'
  await press('To chat')
  expect(words()).toContain('Not sent')
  link = 'connected'
  await act(async () => {
    settling.of(card, client).begin()
    settling.of(card, client).end('Unconfirmed: no answer from your Mac.')
  })
  expect(words()).toContain('Unconfirmed: no answer from your Mac.')
  expect(words()).not.toContain('Not sent')
})

it.each([
  ['a draft', DRAFT],
  ['a held message', HELD],
  ['a report', CODEX]
])('a failed «To chat» on %s does not cover an unconfirmed decision', async (_, card) => {
  const hold = settling.of(card, client)
  hold.begin()
  hold.end('Unconfirmed: no answer from your Mac.')
  mac = () => ({ ok: false, error: 'That workspace is not open in Orca' })
  await draw(card)
  await press('To chat')
  expect(words()).toContain('Unconfirmed: no answer from your Mac.')
  expect(words()).toContain('To chat: That workspace is not open in Orca')
})

it.each([
  ['opened', { ok: true }, 'The chat is open on the Mac.'],
  ['failed', { ok: false, error: 'That workspace is not open in Orca' }, 'That workspace is not']
])('a phone without the switch still reads why, once «To chat» %s', async (_, answer, said) => {
  ask = () => ({ kind: 'denied' })
  mac = () => answer
  await draw(DRAFT)
  await press('To chat')
  expect(words()).toMatch(/allow (Board|Feed) approvals for this phone/)
  expect(words()).toContain(said)
})

it('To chat names the part of a conversation that is answered here', async () => {
  const conversation = { key: 'k1', parts: [QUESTION, cardOf({ id: 'e9' })], messages: [] }
  await draw(cardOf({ id: 'conv:k1', type: 'conversation', inbox: bell({}), conversation }))
  await press('To chat')
  expect(pressed()).toEqual([{ press: 'to-chat', card: 'inbox:b1' }])
})

it.each(['Board', 'Feed'])(
  'without the switch «%s» is told as «Not needed» tells it',
  async (name) => {
    await draw(DRAFT)
    const error = `Turn on «Allow ${name} approvals» for this phone on the Mac first.`
    mac = () => ({ ok: false, error })
    await press('Send via HQ')
    expect(settling.of(DRAFT, client).reason).toMatch(/allow (Board|Feed) approvals for this phone/)
  }
)

const PASS_OVER = { ok: false, error: 'This card changed. Nothing was sent — open it again.' }

it('a pass that only wore out is renewed once, and the same text goes', async () => {
  await draw(DRAFT)
  ask = () => ({ kind: 'preview', preview: look({ token: '2'.repeat(64) }) })
  const answers: unknown[] = [PASS_OVER, { ok: true }]
  mac = () => answers.shift()
  await press('Send via HQ')
  expect(pressed().map(({ token }) => token)).toEqual(['1'.repeat(64), '2'.repeat(64)])
  expect(settling.hidden(DRAFT)).toBe(true)
})

it('a text that changed under the press is not sent', async () => {
  await draw(DRAFT)
  ask = () => ({ kind: 'preview', preview: look({ body: 'Buy now', token: '2'.repeat(64) }) })
  mac = () => PASS_OVER
  await press('Send via HQ')
  expect(pressed()).toHaveLength(1)
  expect(words()).toContain('This card changed. Nothing was sent')
})

it('a draft the Mac has not shown yet cannot be sent', async () => {
  ask = () => new Promise(() => {})
  await draw(DRAFT)
  expect(labels()).not.toContain('Send via HQ')
})

// Custom build (DQ1): a chat's row draws its next question in the same place, over an unsent answer.
const asks = (id: string, title: string, over: object = {}): HqPlusCard =>
  ({
    kind: 'card',
    id,
    at: NOW,
    type: 'move',
    room: 'acme',
    project: 'store',
    address: 'store/till',
    sessionId: 'chat-a',
    title,
    body: null,
    report: null,
    open: true,
    done: null,
    inbox: null,
    entry: {
      id,
      kind: 'chat.report',
      source: 'chat',
      replyTo: null,
      refKind: null,
      refId: null,
      links: [],
      ...over
    }
  }) as unknown as HqPlusCard
const typedField = () => tree!.root.find((node) => node.type === 'textarea')
const typeAnswer = (value: string) =>
  act(async () => typedField().props.onChange({ target: { value } }))
const htmlButton = (label: string) =>
  tree!.root.find(
    (node) =>
      node.type === 'button' &&
      (node.props['aria-label'] === label || node.children.join('') === label)
  )
const sent = () => calls.filter((call) => call.method === 'chat.send').map((call) => call.params)

it('an unsent answer does not go to the question that took the row', async () => {
  await draw(asks('e-1', 'Open the till?'), 'row', true)
  await typeAnswer('yes')
  await draw(asks('e-2', 'Delete the till?'), 'row', true)
  expect(typedField().props.value).toBe('yes')
  expect(htmlButton('Send').props.disabled).toBe(true)
  await act(async () => htmlButton('Send').props.onClick())
  expect(sent()).toEqual([])

  // The row leaves the screen and comes back: still held, still there.
  await draw(asks('e-2', 'Delete the till?'), 'another place', true)
  expect(typedField().props.value).toBe('yes')
  expect(htmlButton('Send').props.disabled).toBe(true)

  // Among other cards each question has only its own words.
  await draw(asks('e-2', 'Delete the till?'), 'list')
  expect(typedField().props.value).toBe('')

  await draw(asks('e-2', 'Delete the till?'), 'row', true)
  await act(async () => htmlButton('Use it as the answer').props.onClick())
  await act(async () => htmlButton('Send').props.onClick())
  expect(sent()).toMatchObject([{ text: 'yes', replyTo: 'e-2' }])
})

it('an unsent answer follows its question through a handoff, into a new row too', async () => {
  await draw(asks('e-1', 'Open the till?'), 'row')
  await typeAnswer('yes')
  await draw(asks('e-2', 'Open the till?', { source: 'handoff', replyTo: 'e-1' }), 'new row')
  expect(typedField().props.value).toBe('yes')
  await act(async () => htmlButton('Send').props.onClick())
  expect(sent()).toMatchObject([{ text: 'yes', replyTo: 'e-2' }])
})

it('an answer on its way is offered to no other question, and comes back only if it failed', async () => {
  const first = asks('e-1', 'Open the till?')
  await draw(first, 'row', true)
  await typeAnswer('yes')
  const hold = settling.of(first, client)
  expect(hold.begin()).toBe(true)
  await draw(asks('e-2', 'Delete the till?'), 'row', true)
  expect(typedField().props.value).toBe('')
  // The same question under its new id waits for that answer instead of sending it twice.
  await draw(asks('e-3', 'Open the till?', { source: 'handoff', replyTo: 'e-1' }), 'row', true)
  expect(typedField().props.value).toBe('yes')
  expect(htmlButton('Send').props.disabled).toBe(true)
  // Nor can it be changed: the answer's success would take the edit with it.
  expect(typedField().props.readOnly).toBe(true)
  await typeAnswer('yes, but later')
  expect(typedField().props.value).toBe('yes')

  await act(async () => hold.end('Refused'))
  await draw(asks('e-2', 'Delete the till?'), 'row', true)
  expect(typedField().props.value).toBe('yes')
  expect(htmlButton('Send').props.disabled).toBe(true)

  expect(hold.begin()).toBe(true)
  await act(async () => hold.end(null))
  expect(typedField().props.value).toBe('')
})

it('a second view of a question never writes its old words back', async () => {
  const question = asks('e-1', 'Open the till?')
  await draw(question, 'row', true)
  await typeAnswer('yes')
  const place = { ids: ['e-1'], chats: ['store/till'], row: false }
  await act(async () => settling.replies.type(place, 'no, wait'))
  await draw(asks('e-2', 'Open the till?', { source: 'handoff', replyTo: 'e-1' }), 'row', true)
  expect(typedField().props.value).toBe('no, wait')
})

it('settling a new question leaves the words begun for the one before', async () => {
  await draw(asks('e-1', 'Open the till?'), 'row', true)
  await typeAnswer('yes')
  const second = asks('e-2', 'Delete the till?')
  await draw(second, 'row', true)
  const hold = settling.of(second, client)
  hold.begin()
  await act(async () => hold.end(null))
  await draw(asks('e-3', 'Close the till?'), 'row', true)
  expect(typedField().props.value).toBe('yes')
  expect(htmlButton('Send').props.disabled).toBe(true)
})

it('an answer the Mac never confirmed is not offered to the next question', async () => {
  const first = asks('e-1', 'Open the till?')
  await draw(first, 'row', true)
  await typeAnswer('yes')
  const hold = settling.of(first, client)
  hold.begin()
  await act(async () => hold.end(HQP_UNCONFIRMED))
  expect(typedField().props.value).toBe('yes')
  await draw(asks('e-2', 'Delete the till?'), 'row', true)
  expect(typedField().props.value).toBe('')
})

it('a chat that got its address between two questions keeps the unsent answer', async () => {
  await draw({ ...asks('e-1', 'Open the till?'), address: null }, 'row', true)
  await typeAnswer('yes')
  await draw(asks('e-2', 'Delete the till?'), 'row', true)
  expect(typedField().props.value).toBe('yes')
  expect(htmlButton('Send').props.disabled).toBe(true)
})
