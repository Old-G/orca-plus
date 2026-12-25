// Custom build (hq-plus-views): the phone wakes without a link — what it reads waits, what it decides does not.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOfflineRpcClient } from '../test-support/offline-rpc-client'
import { SEND_OFFLINE } from '../transport/rpc/phone-send-policy'
import { runRpcOperation } from '../transport/rpc/rpc-operation'

vi.mock('react-native', () => ({
  StyleSheet: { create: <T>(styles: T) => styles },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('./MobileOutgoingReview', () => ({ MobileOutgoingReview: () => null }))
vi.mock('./mobile-hq-plus-parts', () => ({ HqpButton: 'Button', HqpButtons: 'View' }))
vi.mock('./hq-plus-phone-theme', () => ({ hqp: {}, hqpStyles: {} }))

import { useBoardOutbox } from './MobileBoardReview'
import { boardReview } from './hq-plus-phone-operations'
import { useApprovePreview } from './use-approve-preview'

const preview = {
  draftId: 'd1',
  room: null,
  title: 'Slack message',
  body: 'Hello Ann',
  target: '#store',
  thread: null,
  editable: true,
  expires: 1,
  token: 't'.repeat(64),
  work: null
}
const answers = (_method: string, params: unknown) =>
  (params as { kind: string }).kind === 'list'
    ? { kind: 'list', items: [{ draftId: 'd1', room: null, title: 'Reply to Ann' }] }
    : { kind: 'preview', preview }

let page: ReactTestRenderer | null = null
let seen: { items: number; said: boolean; body: string | null; failed: boolean }
const show = (client: ReturnType<typeof createOfflineRpcClient>['client']) => {
  const changed = () => {}
  const Probe = () => {
    const outbox = useBoardOutbox({ client, room: null, onChanged: changed })
    const card = useApprovePreview(client, 'd1')
    seen = {
      items: outbox.items.length,
      said: outbox.said !== null,
      body: card.preview?.body ?? null,
      failed: card.failed
    }
    return null
  }
  return act(async () => {
    page = create(createElement(Probe))
  })
}
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const WAITING = { items: 0, said: false, body: null, failed: false }
const SHOWN = { items: 1, said: false, body: 'Hello Ann', failed: false }

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  act(() => page?.unmount())
  page = null
  vi.useRealTimers()
})

it('board reads wait for the link', async () => {
  const { client, sent, reconnect } = createOfflineRpcClient(answers)
  await show(client)
  // Hours without a link: the polls must not pile up either.
  await pass(3_600_000)
  expect(seen).toEqual(WAITING)
  reconnect()
  await pass(0)
  expect(seen).toEqual(SHOWN)
  expect(sent).toHaveLength(2)
})

it('board reads wait out a relay link that sleep has retired', async () => {
  const { client, reconnect, retire, replace } = createOfflineRpcClient(answers)
  reconnect()
  retire()
  await show(client)
  await pass(60_000)
  expect(seen).toEqual(WAITING)
  await act(replace)
  await pass(0)
  expect(seen).toEqual(SHOWN)
})

it('a board read whose answer sleep swallowed is asked again', async () => {
  let asleep = true
  const { client, reconnect, drop } = createOfflineRpcClient((method, params) =>
    asleep ? undefined : answers(method, params)
  )
  reconnect()
  await show(client)
  drop()
  await pass(1_000)
  expect(seen).toEqual(WAITING)
  asleep = false
  reconnect()
  await pass(0)
  expect(seen).toEqual(SHOWN)
})

it('board decisions still refuse at once and never leave later', async () => {
  const { client, sent, reconnect } = createOfflineRpcClient(answers)
  const pass64 = { draftId: 'd1', token: 't'.repeat(64), expires: 1 }
  const outcomes = [
    { kind: 'decide' as const, ...pass64, reply: { action: 'approve' as const } },
    { kind: 'answer' as const, ...pass64, reply: { action: 'approve' as const } }
  ].map((request) =>
    runRpcOperation(client, boardReview, request).then(
      () => 'sent',
      (error: Error) => error.message
    )
  )
  expect(await Promise.all(outcomes)).toEqual([SEND_OFFLINE, SEND_OFFLINE])
  reconnect()
  await pass(3_600_000)
  expect(sent).toEqual([])
})

it('a board read that fails over a live link says so', async () => {
  const { client, reconnect } = createOfflineRpcClient(() => ({ kind: 'nonsense' }))
  reconnect()
  await show(client)
  await pass(1_000)
  expect(seen).toEqual({ items: 0, said: true, body: null, failed: true })
})
