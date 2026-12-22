// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqProjectPage } from '../../../../../shared/hq-project-pages'
import { useAppStore } from '@/store'
import { useHqProjectPages } from './use-hq-project-pages'

const BEAT = 5 * 60_000
const page = (slug: string) => ({ slug }) as HqProjectPage
const list = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  list.mockReset()
  vi.stubGlobal('api', { hqProjects: { list } })
  useAppStore.setState({ settings: { hqPath: '/hq' } as never })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

it('a reader that never unmounts rereads the pages, retries a failure and keeps the last good list', async () => {
  list
    .mockRejectedValueOnce(new Error('busy'))
    .mockResolvedValueOnce({ ok: true, pages: [page('acme')] })
    .mockResolvedValueOnce({ ok: false, error: 'busy' })
    .mockResolvedValue({ ok: true, pages: [page('acme'), page('billing')] })
  const { result } = renderHook(() => useHqProjectPages(BEAT))
  const slugs = () =>
    result.current.status === 'ready' ? result.current.pages.map(({ slug }) => slug) : null
  await pass(0)
  expect(result.current.status).toBe('error')
  await pass(30_000)
  expect(slugs()).toEqual(['acme'])
  await pass(BEAT)
  expect(list).toHaveBeenCalledTimes(3)
  expect(slugs()).toEqual(['acme'])
  await pass(30_000)
  expect(slugs()).toEqual(['acme', 'billing'])
})
