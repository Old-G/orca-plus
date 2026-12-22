import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useMobileHqPoll, type MobileHqPoll } from './use-mobile-hq-poll'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read is a stub; the client is never used.
const client = {} as RpcClient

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
  for (const value of ['board', 'board', 'board 2']) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(seen.state).toMatchObject({ status: 'ready', value })
  }
  expect(read).toHaveBeenCalledTimes(4)
  act(() => page?.unmount())
})
