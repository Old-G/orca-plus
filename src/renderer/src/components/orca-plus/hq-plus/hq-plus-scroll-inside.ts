// Custom build (P1b, owner 28.11): the feed and «Waiting for you» scroll only their own list. scrollIntoView
// also scrolls every clipped ancestor — the Board's column (overflow: hidden) rode up with the composer and
// left a blank strip under it, then fell back when the Approve was decided (P1-shots 3.png → 4.png).

export type HqPlusScrollBox = {
  /** The row's top inside the scroller's content (0 = the content's first pixel). */
  rowTop: number
  rowHeight: number
  clientHeight: number
  scrollHeight: number
}

function clampTop(top: number, box: HqPlusScrollBox): number {
  return Math.round(Math.min(Math.max(top, 0), Math.max(0, box.scrollHeight - box.clientHeight)))
}

/** The scrollTop that centres the row; a row taller than the view shows its top. */
export function hqPlusCenterTop(box: HqPlusScrollBox): number {
  const top =
    box.rowHeight >= box.clientHeight
      ? box.rowTop
      : box.rowTop - (box.clientHeight - box.rowHeight) / 2
  return clampTop(top, box)
}

/** Centres `row` inside `scroller` without touching any other scroll position on the page. */
export function hqPlusCenterInside(
  scroller: HTMLElement,
  row: HTMLElement,
  behavior: ScrollBehavior = 'smooth'
): void {
  const rowTop =
    row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
  scroller.scrollTo({
    top: hqPlusCenterTop({
      rowTop,
      rowHeight: row.offsetHeight,
      clientHeight: scroller.clientHeight,
      scrollHeight: scroller.scrollHeight
    }),
    behavior
  })
}

/** Opens the scroller on its newest (last) row, again only inside itself. */
export function hqPlusScrollToEnd(scroller: HTMLElement): void {
  scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
}
