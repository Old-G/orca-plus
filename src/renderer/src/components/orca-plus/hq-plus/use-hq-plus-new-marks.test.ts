// @vitest-environment happy-dom
// Custom build (P8): what came while Progress covered the feed must not count as seen — it has no popup.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqPlusLogItem } from '../../../../../shared/hq-plus-log'
import { useHqPlusNewMarks } from './use-hq-plus-new-marks'

const KEY = 'orca-plus.hq-plus-seen-until'
const row = (id: string, at: number) => ({ id, at, kind: 'line' }) as HqPlusLogItem

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000 })
  document.body.innerHTML = '<div class="hq-plus"></div>'
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  Element.prototype.checkVisibility = () => true
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('what came under a cover is new when the feed returns, also after a restart', () => {
  const hook = renderHook(({ items, covered }) => useHqPlusNewMarks(items, true, covered), {
    initialProps: { items: [row('a', 500)], covered: false }
  })
  hook.rerender({ items: [row('a', 500), row('b', 900)], covered: false })
  expect([...hook.result.current.newIds]).toEqual([])

  hook.rerender({ items: [row('a', 500), row('b', 900)], covered: true })
  act(() => void vi.advanceTimersByTime(60_000))
  const later = [row('a', 500), row('b', 900), row('c', 30_000)]
  hook.rerender({ items: later, covered: true })
  expect([...hook.result.current.newIds]).toEqual(['c'])
  hook.unmount()
  expect(localStorage.getItem(KEY)).toBe('1000')

  const again = renderHook(() => useHqPlusNewMarks(later, true, false))
  expect([...again.result.current.newIds]).toEqual(['c'])
})
