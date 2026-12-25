// Custom build (phone-report-accept): «Accept N» on a report's card; only the Mac is a stub.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hqPlusLog, type HqPlusCard } from '../../../src/shared/hq-plus-log'
import type { ConnectionState } from '../transport/connection/connection-state'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T) => styles },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
  Platform: { OS: 'ios' }
}))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))

import { HqpCardSettling } from './hqp-card-settling'
import { MobileHqPlusCard } from './MobileHqPlusCard'

const NOW = Date.parse('2027-01-15T18:42:00Z')
const DAILY = 'daily/2027-01-15.md'
const SEND = 'hqProjects.reportDecisionsOnDesktop'
const rows = (...numbers: number[]) =>
  `# Day\n\n## Decide\n\n| № | What |\n|---|---|\n${numbers.map((n) => `| ${n} | rule ${n} |\n`).join('')}\n## Mine\n\n| 9 | tidy |\n`

let state: ConnectionState
let page: () => unknown
let decide: () => unknown
let sent: { method: string; params: unknown }[]
let listeners: Set<(state: ConnectionState) => void>
let settling: HqpCardSettling | undefined
let renderer: ReactTestRenderer | null = null
const onChanged = vi.fn()

const stub = {
  getState: () => state,
  onStateChange: (listener: (state: ConnectionState) => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  sendRequest: async (method: string, params: unknown, options?: SendRequestOptions) => {
    if (state !== 'connected' && options?.failWhenDisconnected) {
      throw new Error(`Not connected: ${method}`)
    }
    sent.push({ method, params })
    return { id: '1', ok: true, result: await (method === SEND ? decide() : page()) }
  }
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card only calls these three.
const client = stub as unknown as RpcClient

function reportCard(refId: string, doneAt: number | null = null): HqPlusCard {
  const card = hqPlusLog(
    [],
    [
      {
        id: 'rp',
        kind: 'hq-report',
        title: 'New report',
        body: 'Day review is ready',
        urgency: 'normal',
        refKind: null,
        refId,
        actions: [],
        dedupeKey: null,
        createdAt: NOW,
        readAt: null,
        doneAt,
        doneAction: doneAt ? 'seen' : null
      }
    ],
    NOW - 1000
  ).find((entry) => entry.kind === 'card')
  if (card?.kind !== 'card') {
    throw new Error('no report card')
  }
  return card
}

const element = (card: HqPlusCard) =>
  createElement(MobileHqPlusCard, {
    card,
    flash: false,
    bare: true,
    ctx: {
      client,
      hqPath: '/Users/me/HQ',
      chatOf: () => null,
      colorOf: () => null,
      openChat: vi.fn(),
      openLink: vi.fn(),
      openReport: vi.fn(),
      onChanged,
      settling
    }
  })
const show = (card = reportCard(DAILY)) =>
  act(async () => {
    renderer = create(element(card))
  })
const buttons = () => renderer!.root.findAll((node) => node.type === 'button')
const labels = () => buttons().map((node) => String(node.props.children))
const accept = () => buttons().find((node) => String(node.props.children).startsWith('Accept'))
const pressAccept = () => act(async () => accept()!.props.onClick({ detail: 1 }))
const words = () => JSON.stringify(renderer!.toJSON())
const decisions = () => sent.filter((call) => call.method === SEND).map((call) => call.params)

beforeEach(() => {
  vi.useFakeTimers()
  state = 'connected'
  page = () => ({ ok: true, markdown: rows(1, 2, 4) })
  decide = () => ({ ok: true })
  sent = []
  listeners = new Set()
  settling = new HqpCardSettling()
  onChanged.mockReset()
})
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

it('accepts every proposal from the phone', async () => {
  await show()
  expect(labels().slice(0, 3)).toEqual(['Done', 'Accept 1, 2, 4', 'Open report'])
  await pressAccept()
  expect(decisions()).toEqual([{ path: DAILY, text: '1 да, 2 да, 4 да' }])
  expect(settling!.hidden(reportCard(DAILY))).toBe(true)
  expect(onChanged).toHaveBeenCalledOnce()
})

it.each([
  ['the Mac could not read the file', DAILY, () => ({ ok: false, error: 'No such page' })],
  ['the read is not back yet', DAILY, () => new Promise(() => {})],
  ['nothing in it waits for a decision', DAILY, () => ({ ok: true, markdown: '# Day\n\nQuiet.' })],
  [
    'it is a Codex review',
    'updates/codex-review-2027-01-15.md',
    () => ({ ok: true, markdown: rows(1, 2) })
  ]
])('offers no Accept when %s', async (_why, path, read) => {
  page = read
  await show(reportCard(path))
  expect(labels()).toContain('Open report')
  expect(accept()).toBeUndefined()
})

it('a decided report is not read and offers no Accept', async () => {
  await show(reportCard(DAILY, NOW))
  expect(sent).toEqual([])
  expect(accept()).toBeUndefined()
})

it.each(['with the screen lock', 'without it'])(
  'two presses at once start one chat, %s',
  async (lock) => {
    settling = lock === 'without it' ? undefined : settling
    decide = () => new Promise(() => {})
    await show()
    const { onClick } = accept()!.props
    await act(async () => {
      onClick({ detail: 1 })
      onClick({ detail: 1 })
    })
    expect(decisions()).toHaveLength(1)
  }
)

it.each([
  [
    'the window refused',
    () => ({ ok: false, error: 'Orca+ has no open window on the Mac to run this in.' }),
    'has no open window'
  ],
  [
    'the answer was lost',
    () => {
      throw markRpcDeliveryUnknown(new Error('Connection closed'))
    },
    'Unconfirmed'
  ]
])('keeps the card and says why when %s', async (_why, answer, said) => {
  decide = answer
  await show()
  await pressAccept()
  expect(words()).toContain(said)
  expect(settling!.hidden(reportCard(DAILY))).toBe(false)
  expect(accept()).toBeDefined()
  expect(onChanged).not.toHaveBeenCalled()
})

it('pressed without a link sends nothing, then or later', async () => {
  await show()
  state = 'reconnecting'
  await pressAccept()
  expect(words()).toContain('Not sent: no connection to your Mac.')
  state = 'connected'
  await act(async () => listeners.forEach((listener) => listener('connected')))
  expect(decisions()).toEqual([])
  expect(accept()).toBeDefined()
})

it('follows the file: new numbers are the ones sent, and an unread file takes the button away', async () => {
  await show()
  page = () => ({ ok: true, markdown: rows(2) })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000)
  })
  expect(labels()).toContain('Accept 2')
  await pressAccept()
  expect(decisions()).toEqual([{ path: DAILY, text: '2 да' }])
  page = () => ({ ok: false, error: 'No such page' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000)
  })
  expect(accept()).toBeUndefined()
})

it('one report’s numbers never stand on another’s card', async () => {
  await show()
  page = () => new Promise(() => {})
  await act(async () => renderer!.update(element(reportCard('daily/2027-01-16.md'))))
  expect(accept()).toBeUndefined()
})
