// Custom build (agent-permission): a chat's go-ahead request answered on the phone, over a stubbed Mac.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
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
type Call = Record<string, unknown> & { kind?: string }
type Ask = { kind: 'request' | 'again' | 'draft'; chat: boolean; given?: 'approved' | 'rejected' }

const entry = (id: string, source: string, sessionId: string | null = 'chat-a') => ({
  id,
  source,
  sessionId,
  status: 'open',
  title: 'Permission: Restart the shop',
  refKind: 'draft',
  refId: 'd1',
  links: []
})
const cardOf = (row: ReturnType<typeof entry>) =>
  ({
    kind: 'card',
    type: 'approve',
    id: row.id,
    title: row.title,
    body: 'docker compose restart web',
    open: true,
    at: NOW,
    room: 'acme',
    project: 'store',
    sessionId: row.sessionId,
    inbox: null,
    entry: row
  }) as unknown as HqPlusCard
const REQUEST = cardOf(entry('e1', 'agent-permission'))
const AGAIN = cardOf(entry('e2', 'agent-permission-resend'))
const NOBODY = cardOf(entry('e3', 'agent-permission', null))
const DRAFT = cardOf({ ...entry('e4', 'approve-gate'), title: 'Approve: message → #acme' })

const look = (ask: Ask, over = {}) => ({
  draftId: 'd1',
  room: null,
  title: 'Restart the shop',
  body: 'docker compose restart web',
  target: '',
  thread: null,
  editable: false,
  expires: NOW + 180_000,
  token: '1'.repeat(64),
  work: null,
  ask,
  ...over
})

/** null: the Mac shows this one only itself. */
let preview: ReturnType<typeof look> | null
let answer: (params: Call) => unknown
let link: 'connected' | 'reconnecting'
let calls: { method: string; params: Call; options: unknown }[]
const client = {
  getState: () => link,
  onStateChange: () => () => {},
  sendRequest: async (method: string, params: Call, options: unknown) => {
    calls.push({ method, params, options })
    return params.kind === 'ask'
      ? {
          id: '1',
          ok: true,
          result: preview ? { kind: 'preview', preview } : { kind: 'changed', why: 'mac-only' }
        }
      : { id: '1', ok: true, result: await answer(params) }
  }
} as unknown as RpcClient

let tree: ReactTestRenderer | undefined
let settling: HqpCardSettling
const root = () => tree!.root
const draw = (card: HqPlusCard) =>
  act(async () => {
    const next = createElement(MobileHqPlusCard, {
      key: card.id,
      card,
      flash: false,
      ctx: {
        client,
        hqPath: '/Users/me/HQ',
        chatOf: () => ({ title: 'Docs' }) as never,
        colorOf: () => null,
        openChat: () => {},
        openLink: () => {},
        openReport: () => {},
        onChanged: () => {},
        settling
      }
    })
    if (tree) {
      tree.update(next)
    } else {
      tree = create(next)
    }
  })
const words = (node: ReactTestInstance | string = root()): string =>
  typeof node === 'string' ? node : node.children.map(words).join(' ')
const buttons = () =>
  root()
    .findAll((node) => node.type === 'button')
    .map((node) => node.props['aria-label'] ?? words(node).trim())
const press = (label: string, times = 1) =>
  act(async () => {
    const found = root().find(
      (node) => node.type === 'button' && (node.props['aria-label'] ?? words(node).trim()) === label
    )
    expect(found.props.disabled, label).not.toBe(true)
    for (let n = 0; n < times; n++) {
      found.props.onClick()
    }
  })
const note = () => root().find((node) => node.type === 'textarea')
const type = (value: string) => act(async () => note().props.onChange({ target: { value } }))
const later = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const answers = () =>
  calls.flatMap(({ params }) => (params.kind === 'answer' ? [params.reply] : []))

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  settling = new HqpCardSettling()
  link = 'connected'
  calls = []
  preview = look({ kind: 'request', chat: true })
  answer = () => ({ kind: 'saved' })
})
afterEach(() => {
  act(() => tree?.unmount())
  tree = undefined
  vi.useRealTimers()
})

it('a go-ahead request can be approved from the phone once, and Send again comes back when the chat did not take it', async () => {
  await draw(REQUEST)
  expect(words()).toContain('Restart the shop')
  expect(words()).toContain('docker compose restart web')
  expect(buttons()).toEqual(['Approve', 'Reject', 'To chat', 'Tell agent'])
  await type('only the web one')
  await press('Approve', 2)
  expect(answers()).toEqual([{ action: 'approve', note: 'only the web one' }])
  expect(settling.hidden(REQUEST)).toBe(true)

  expect(settling.hidden(AGAIN)).toBe(false)
  preview = look({ kind: 'again', chat: true, given: 'rejected' }, { token: '2'.repeat(64) })
  await draw(AGAIN)
  expect(buttons()).toEqual(['Send again', 'To chat', 'Tell agent'])
  expect(words()).toContain('your answer once more: rejected')
  expect(note().props.value).toBe('')
  await press('Send again', 2)
  expect(answers().slice(1)).toEqual([{ action: 'again' }])
  expect(settling.hidden(AGAIN)).toBe(true)
  expect(settling.hidden(cardOf(entry('e5', 'agent-permission-resend')))).toBe(false)
})

it.each(['Approve', 'Reject'])(
  'a request that changed on the screen is not answered by the %s aimed at the old one',
  async (label) => {
    await draw(REQUEST)
    preview = look({ kind: 'request', chat: true }, { body: 'docker volume rm data' })
    await later(150_000)
    expect(words()).toContain('The card changed.')
    await press(label)
    expect(answers()).toEqual([])
    await press(label)
    expect(answers()).toHaveLength(1)
  }
)

it('a request that changed under the press is not answered with the new pass', async () => {
  await draw(REQUEST)
  answer = () => {
    preview = look({ kind: 'request', chat: true }, { body: 'docker volume rm data' })
    return { kind: 'changed' }
  }
  await press('Reject')
  expect(answers()).toHaveLength(1)
  expect(settling.hidden(REQUEST)).toBe(false)
})

it('without a link nothing is answered or told later, and the note stays', async () => {
  await draw(REQUEST)
  await type('only the web one')
  link = 'reconnecting'
  await press('Approve')
  await press('Tell agent')
  link = 'connected'
  await later(60_000)
  expect(calls.filter(({ params }) => params.kind !== 'ask')).toEqual([])
  expect(words()).toContain('Not sent: no connection to your Mac.')
  expect(note().props.value).toBe('only the web one')
})

it('a note alone goes to the asking chat and decides nothing', async () => {
  await draw(REQUEST)
  await type('which server?')
  await press('Tell agent', 2)
  expect(answers()).toEqual([])
  expect(calls.filter(({ method }) => method === 'chat.send').map(({ params }) => params)).toEqual([
    {
      address: 'chat-a',
      text: 'The owner about your request «Restart the shop» (not decided yet):\nwhich server?',
      onClosed: 'revive',
      exact: true,
      callerCwd: '/Users/me/HQ'
    }
  ])
  expect(settling.hidden(REQUEST)).toBe(false)
  expect(note().props.value).toBe('')
  expect(buttons()).toContain('Approve')
})

it('a request no chat made: its note waits for a chat to take it, and a failure says why', async () => {
  preview = look({ kind: 'request', chat: false })
  await draw(NOBODY)
  await type('at night')
  answer = () => {
    throw new Error('Not delivered: The chat refused the message. Send again.')
  }
  await press('Approve')
  expect(calls.at(-1)?.options).toMatchObject({ timeoutMs: 300_000, failWhenDisconnected: true })
  expect(settling.hidden(NOBODY)).toBe(false)
  expect(words()).toContain('Not delivered: The chat refused the message.')
  expect(note().props.value).toBe('at night')
  answer = () => ({})
  await press('Tell agent')
  expect(calls.at(-1)).toMatchObject({
    method: 'hq.jobReply',
    params: { entryId: 'e3', text: 'at night' }
  })
})

it('Send again with a note still typed sends neither, and says where the note goes', async () => {
  preview = look({ kind: 'again', chat: true, given: 'approved' })
  await draw(AGAIN)
  await type('only the web one')
  await press('Send again')
  expect(answers()).toEqual([])
  expect(words()).toContain('Send again does not carry the note.')
  expect(note().props.value).toBe('only the web one')
  await press('Tell agent')
  await type('and the cache')
  await press('Send again')
  await type('')
  link = 'reconnecting'
  await press('Send again')
  expect(words()).toContain('Not sent: no connection to your Mac.')
  link = 'connected'
  await press('Send again')
  expect(answers()).toEqual([{ action: 'again' }])
})

it("a held message without its own row yet is not called an agent's draft", async () => {
  preview = null
  await draw(DRAFT)
  expect(words()).toContain('Open it on the Mac to decide.')
  expect(words()).not.toContain("An agent's draft")
  expect(words()).not.toContain('Send via HQ')
})

it("an agent's own draft can be dropped here; sending it is said to be the Mac's", async () => {
  preview = look({ kind: 'draft', chat: false }, { title: 'message → #acme' })
  await draw(DRAFT)
  expect(words()).toContain('Send via HQ')
  expect(buttons()).toEqual(['Not needed', 'To chat'])
  await press('Not needed')
  expect(answers()).toEqual([{ action: 'drop' }])
})

it('a phone without the switch shows the request and can press nothing', async () => {
  const { sendRequest } = client
  client.sendRequest = (async (method: string, params: Call) => {
    calls.push({ method, params, options: null })
    return { id: '1', ok: true, result: { kind: 'denied' } }
  }) as never
  await draw(REQUEST)
  client.sendRequest = sendRequest
  expect(words()).toContain('docker compose restart web')
  expect(words()).toContain('allow Board approvals')
  const live = root().findAll((node) => node.type === 'button' && node.props.disabled !== true)
  expect(live.map((node) => words(node).trim())).toEqual(['To chat'])
})
