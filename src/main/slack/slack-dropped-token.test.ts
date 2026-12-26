import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ token: null as string | null }))
vi.mock('./slack-credential-store', () => ({ getStoredSlackMetadata: () => null }))
vi.mock('./slack-reader-token-store', () => ({
  saveSlackReaderToken: async (token: string) => {
    store.token = token
  },
  clearSlackReaderToken: async () => {
    store.token = null
  },
  hasSlackReaderToken: () => store.token !== null,
  loadSlackReaderToken: () => store.token,
  getSlackReaderMetadata: () => null
}))

import { hqReaderHealth } from '../hq-today/hq-reader-outage'
import { createSlackLedgerApi } from './slack-ledger-api'
import { connectSlackReader, disconnectSlackReader } from './slack-reader'

const ledger = (token: string) =>
  createSlackLedgerApi(
    token,
    'U0',
    async () => 'Ann',
    async () => false
  )
let answer: (query: string | null) => Response | Promise<Response>
const send = vi.fn(async (_url: string, init?: RequestInit) =>
  answer(new URLSearchParams(String(init?.body ?? '')).get('query'))
)
const ok = (body: object): Response => new Response(JSON.stringify({ ok: true, ...body }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', send)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  send.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('sends nothing with a token disconnected while Slack’s rate limit is waited out', async () => {
  store.token = 'xoxp-a'
  answer = () => new Response('', { status: 429, headers: { 'retry-after': '5' } })
  const read = ledger('xoxp-a')
    .withOwner(Date.now())
    .catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(send).toHaveBeenCalledTimes(1)
  await disconnectSlackReader()
  await vi.advanceTimersByTimeAsync(10_000)
  const error = await read
  expect(error).toMatchObject({ code: 'token_dropped' })
  expect(send).toHaveBeenCalledTimes(1)
  const report = vi.fn()
  hqReaderHealth({ pollMs: 30_000, report, recovered: () => {} }).failed(error)
  expect(report).not.toHaveBeenCalled()
})

it('asks no second search and no thread once disconnected, and reads again once reconnected', async () => {
  store.token = 'xoxp-b'
  answer = async () => {
    await disconnectSlackReader()
    return ok({ messages: { matches: [] } })
  }
  const api = ledger('xoxp-b')
  await api.withOwner(Date.now())
  expect(send).toHaveBeenCalledTimes(1)
  await expect(api.thread?.('C1', '1.0', false)).rejects.toMatchObject({ code: 'token_dropped' })
  expect(send).toHaveBeenCalledTimes(1)

  answer = () => ok({ team_id: 'T1', user_id: 'U0', messages: { matches: [] } })
  expect(await connectSlackReader('xoxp-b')).toMatchObject({ ok: true })
  await expect(ledger('xoxp-b').withOwner(Date.now())).resolves.toEqual([])
  expect(await connectSlackReader('xoxp-c')).toMatchObject({ ok: true })
  await expect(ledger('xoxp-b').withOwner(Date.now())).rejects.toMatchObject({
    code: 'token_dropped'
  })
})
