import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createOfflineRpcClient } from '../test-support/offline-rpc-client'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useMobileHqPoll, type MobileHqPoll } from './use-mobile-hq-poll'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read is a stub; the hook only watches its link.
const client = { onStateChange: () => () => {} } as unknown as RpcClient

afterEach(() => vi.useRealTimers())

it('keepLast: a failed reread leaves the last value, a failed first read is still an error', async () => {
  vi.useFakeTimers()
  const read = vi
    .fn<() => Promise<{ value: string } | { error: string }>>()
    .mockResolvedValueOnce({ error: 'first' })
    .mockResolvedValueOnce({ value: 'board' })
    .mockResolvedValueOnce({ error: 'offline' })
    .mockResolvedValue({ value: 'board 2' })
  const seen: { state: MobileHqPoll<string> } = { state: { status: 'loading' } }
  const Probe = () => {
    seen.state = useMobileHqPoll(client, read, true).state
    return null
  }
  let page: ReturnType<typeof create> | undefined
  await act(async () => {
    page = create(createElement(Probe))
  })
  expect(seen.state).toMatchObject({ status: 'error', message: 'first' })
  for (const [value, failure] of [['board'], ['board', 'offline'], ['board 2']]) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(seen.state).toMatchObject({ status: 'ready', value })
    expect(seen.state).toEqual(expect.objectContaining(failure ? { failure } : { value }))
  }
  expect(read).toHaveBeenCalledTimes(4)
  act(() => page?.unmount())
})

it.each(['slept', 'moved'])('a read lost when the link %s runs again at once', async (how) => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const phoneLink = createOfflineRpcClient(() => 'feed')
  const { client: phone } = phoneLink
  if (how === 'slept') {
    phoneLink.reconnect()
    phoneLink.retire()
  }
  const read = async (rpc: RpcClient) => ({
    value: (await rpc.sendRequest('hq.feed', {})).ok ? 'feed' : ''
  })
  const seen: { state: MobileHqPoll<string> } = { state: { status: 'loading' } }
  const Probe = () => {
    seen.state = useMobileHqPoll(phone, read).state
    return null
  }
  let page: ReturnType<typeof create> | undefined
  await act(async () => {
    page = create(createElement(Probe))
  })
  expect(seen.state.status).toBe(how === 'slept' ? 'error' : 'loading')
  await act(how === 'slept' ? phoneLink.replace : phoneLink.switchPath)
  await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
  expect(seen.state).toMatchObject({ status: 'ready', value: 'feed' })
  act(() => page?.unmount())
})
