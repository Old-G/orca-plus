// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useHqPlusData } from './use-hq-plus-data'

afterEach(cleanup)

it('runs only with a feed read begun after the call', async () => {
  const feeds: ((ok: boolean) => void)[] = []
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      pulseBell: { onChanged: () => () => {} },
      runtime: {
        call: ({ method }: { method: string }) =>
          method.startsWith('hq.feed')
            ? new Promise((resolve) => {
                feeds.push((ok) =>
                  resolve(ok ? { ok, result: {} } : { ok, error: { message: 'offline' } })
                )
              })
            : Promise.resolve({ ok: true, result: null })
      }
    }
  })
  const finish = async (index: number, ok = true): Promise<void> => {
    await vi.waitFor(() => expect(feeds.length).toBeGreaterThan(index))
    await act(async () => feeds[index]?.(ok))
  }
  const { result } = renderHook(() => useHqPlusData('room-a'))
  await vi.waitFor(() => expect(feeds).toHaveLength(1))

  const run = vi.fn()
  const undone = vi.fn()
  act(() => {
    result.current.afterRead(run)
    result.current.afterRead(undone)()
  })
  await finish(0)
  expect(run).not.toHaveBeenCalled()
  await finish(1, false)
  expect(run).not.toHaveBeenCalled()
  act(() => result.current.reload())
  await finish(2)
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
  expect(undone).not.toHaveBeenCalled()
})
