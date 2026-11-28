// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { hqPlusCenterInside, hqPlusCenterTop, hqPlusScrollToEnd } from './hq-plus-scroll-inside'

describe('hqPlusCenterTop (P1b)', () => {
  it('centres a row shorter than the view', () => {
    expect(
      hqPlusCenterTop({ rowTop: 1000, rowHeight: 200, clientHeight: 600, scrollHeight: 3000 })
    ).toBe(800)
  })
  it('shows the top of a row taller than the view', () => {
    expect(
      hqPlusCenterTop({ rowTop: 1000, rowHeight: 900, clientHeight: 600, scrollHeight: 3000 })
    ).toBe(1000)
  })
  it('clamps to the content: the last row cannot be pulled above the bottom', () => {
    expect(
      hqPlusCenterTop({ rowTop: 2800, rowHeight: 200, clientHeight: 600, scrollHeight: 3000 })
    ).toBe(2400)
    expect(
      hqPlusCenterTop({ rowTop: 50, rowHeight: 100, clientHeight: 600, scrollHeight: 3000 })
    ).toBe(0)
  })
  it('a list shorter than its view never scrolls', () => {
    expect(
      hqPlusCenterTop({ rowTop: 300, rowHeight: 100, clientHeight: 600, scrollHeight: 500 })
    ).toBe(0)
  })
})

function box(element: HTMLElement, top: number, sizes: Partial<HTMLElement>): void {
  element.getBoundingClientRect = () => ({ top }) as DOMRect
  for (const [key, value] of Object.entries(sizes)) {
    Object.defineProperty(element, key, { value, configurable: true })
  }
}

describe('hqPlusCenterInside (P1b)', () => {
  it('scrolls only the list, never an ancestor (scrollIntoView lifted the Board column)', () => {
    const column = document.createElement('div')
    const scroller = document.createElement('div')
    const row = document.createElement('div')
    column.append(scroller)
    scroller.append(row)
    const columnScroll = vi.fn()
    column.scrollTo = columnScroll as never
    const listScroll = vi.fn()
    scroller.scrollTo = listScroll as never
    row.scrollIntoView = vi.fn()
    scroller.scrollTop = 100
    box(scroller, 50, { clientHeight: 600, scrollHeight: 3000 })
    // On screen 900px below the list's top edge → 1000px into its content.
    box(row, 950, { offsetHeight: 200 })
    hqPlusCenterInside(scroller, row)
    expect(listScroll).toHaveBeenCalledWith({ top: 800, behavior: 'smooth' })
    expect(columnScroll).not.toHaveBeenCalled()
    expect(row.scrollIntoView).not.toHaveBeenCalled()
  })
  it('opens the feed on its last row inside the list', () => {
    const scroller = document.createElement('div')
    box(scroller, 0, { clientHeight: 600, scrollHeight: 2000 })
    hqPlusScrollToEnd(scroller)
    expect(scroller.scrollTop).toBe(1400)
  })
})
