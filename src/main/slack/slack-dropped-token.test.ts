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
  getSlackReaderMetadata: () => (store.token ? { user: { id: 'U0' } } : null)
}))

import { hqReaderHealth } from '../hq-today/hq-reader-outage'
import { createSlackLedgerApi } from './slack-ledger-api'
import { createSlackCredentialTurns } from './slack-credential-turns'
import { slackOwnerPost } from './slack-owner-actions'
import { connectSlackReader, disconnectSlackReader } from './slack-reader'
import { keepOnSlackConnection } from './slack-request'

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

const methods = (): string[] => send.mock.calls.map(([url]) => String(url).split('/').at(-1) ?? '')
const signedIn = { team_id: 'T1', user_id: 'U0', messages: { matches: [] } }

it('never sends an approved message of the old connection after a reconnect with the same token', async () => {
  store.token = 'xoxp-d'
  answer = () => new Response('', { status: 429, headers: { 'retry-after': '20' } })
  const post = slackOwnerPost({ channel: 'C1', threadTs: null, text: 'hi' })
  await vi.advanceTimersByTimeAsync(1_000)
  await disconnectSlackReader()
  answer = () => ok(signedIn)
  expect(await connectSlackReader('xoxp-d')).toMatchObject({ ok: true })
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await post).toBe('failed')
  expect(methods().filter((method) => method === 'chat.postMessage')).toHaveLength(1)
  expect(await slackOwnerPost({ channel: 'C1', threadTs: null, text: 'new' })).toBe('done')
})

it('lets a run of the old connection start no further request after the reconnect', async () => {
  store.token = 'xoxp-e'
  let release = (): void => {}
  answer = () => new Promise((resolve) => (release = () => resolve(ok({ channels: [] }))))
  // A post to a person looks up the DM first and goes on without it.
  const post = slackOwnerPost({ channel: 'U1', threadTs: null, text: 'hi' })
  await vi.advanceTimersByTimeAsync(0)
  await disconnectSlackReader()
  const releaseLookup = release
  answer = () => ok(signedIn)
  expect(await connectSlackReader('xoxp-e')).toMatchObject({ ok: true })
  releaseLookup()
  expect(await post).toBe('failed')
  expect(methods()).not.toContain('chat.postMessage')
})

it('keeps the token refused to everyone else while a reconnect is being checked', async () => {
  store.token = 'xoxp-f'
  await disconnectSlackReader()
  let refuse = (): void => {}
  answer = () =>
    new Promise((resolve) => {
      refuse = () => resolve(new Response(JSON.stringify({ ok: false, error: 'invalid_auth' })))
    })
  const connecting = connectSlackReader('xoxp-f')
  await vi.advanceTimersByTimeAsync(0)
  await expect(ledger('xoxp-f').withOwner(Date.now())).rejects.toMatchObject({
    code: 'token_dropped'
  })
  refuse()
  expect(await connecting).toMatchObject({ ok: false })
  expect(methods()).toEqual(['auth.test'])
  await expect(ledger('xoxp-f').withOwner(Date.now())).rejects.toMatchObject({
    code: 'token_dropped'
  })
})

it('a second save of the token, still being checked when Remove is pressed, does not bring it back', async () => {
  answer = () => ok(signedIn)
  expect(await connectSlackReader('xoxp-g')).toMatchObject({ ok: true })
  const finish: (() => void)[] = []
  answer = (query) =>
    query === null
      ? ok(signedIn)
      : new Promise((resolve) => {
          finish.push(() => resolve(ok(signedIn)))
        })
  const second = connectSlackReader('xoxp-g')
  const other = connectSlackReader('xoxp-h')
  await vi.advanceTimersByTimeAsync(0)
  expect(finish).toHaveLength(2)
  await disconnectSlackReader()
  finish.forEach((one) => one())
  expect(await Promise.all([second, other])).toMatchObject([{ ok: false }, { ok: false }])
  expect(store.token).toBeNull()
})

it('a removal pressed while a save is being written clears what it wrote', async () => {
  const turns = createSlackCredentialTurns()
  const save = turns.beginConnect()
  let written = (): void => {}
  let saved = false
  const saving = save(async () => {
    await new Promise<void>((resolve) => (written = resolve))
    saved = true
  }).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(0)
  const removing = turns.remove(async () => {
    saved = false
  })
  written()
  expect(await saving).toMatchObject({ code: 'token_dropped' })
  await removing
  expect(saved).toBe(false)
})

it.each(['stays removed', 'is back with the same token', 'is replaced by another token'])(
  'private work that finishes or fails after its reader %s keeps nothing',
  async (then) => {
    answer = () => ok(signedIn)
    const kept: string[] = []
    const keep = (words: string): void => void kept.push(words)
    for (const outcome of [async () => 'words', () => Promise.reject(new Error('no such file'))]) {
      expect(await connectSlackReader('xoxp-i')).toMatchObject({ ok: true })
      // Work that does not listen to the signal: the check before `keep` alone must hold.
      const work = async (dropped: AbortSignal): Promise<string> => {
        if (then !== 'is replaced by another token') {
          await disconnectSlackReader()
        }
        if (then !== 'stays removed') {
          const next = then === 'is replaced by another token' ? 'xoxp-j' : 'xoxp-i'
          expect(await connectSlackReader(next)).toMatchObject({ ok: true })
        }
        expect(dropped.aborted).toBe(true)
        return outcome()
      }
      await expect(keepOnSlackConnection('xoxp-i', work, keep)).rejects.toMatchObject({
        code: 'token_dropped'
      })
    }
    expect(kept).toEqual([])

    expect(await connectSlackReader('xoxp-i')).toMatchObject({ ok: true })
    await keepOnSlackConnection('xoxp-i', async () => 'words', keep)
    expect(kept).toEqual(['words'])
  }
)
