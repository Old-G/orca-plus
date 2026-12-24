// Custom build (hq-plus-views): a decision's buttons on the phone take a tap only when they stood still before it
// and under it. A finger has no hover to aim with, so what counts is how long the button has been where it is.
import { useEffect, useRef, useState } from 'react'
import { STEADY_SETTLE_MS, type SteadyClick } from './use-steady-click'

const LOOK_MS = 200
/** Scrolling this soon after the finger, or after its own last step, is the owner's own. */
const OWN_SCROLL_MS = 150
const HELD_MS = 4000

type Place = { top: number; left: number }
type Spot = { seen: Place; page: Place; label: string; since: number }

const apart = (a: Place, b: Place): boolean =>
  Math.abs(a.top - b.top) >= 1 || Math.abs(a.left - b.left) >= 1

const labelOf = (button: HTMLButtonElement): string =>
  `${button.disabled}|${button.getAttribute('aria-label') ?? ''}|${button.textContent ?? ''}`

export function useStillTap(): SteadyClick {
  const ref = useRef<HTMLDivElement>(null)
  const spots = useRef(new Map<HTMLButtonElement, Spot>())
  const down = useRef<{ button: HTMLButtonElement | null; at: number } | null>(null)
  const taken = useRef<{ button: HTMLButtonElement; at: number } | null>(null)
  const ownScrollAt = useRef(Number.NEGATIVE_INFINITY)
  const [holds, setHolds] = useState(0)

  const buttonAt = (target: EventTarget | null): HTMLButtonElement | null => {
    const button = target instanceof Element ? target.closest('button') : null
    return button && ref.current?.contains(button) ? button : null
  }

  /** A finger on a checkbox's words presses the checkbox. */
  const aimedAt = (target: EventTarget | null): HTMLButtonElement | null =>
    buttonAt(target) ??
    buttonAt((target instanceof Element ? target.closest('label')?.control : null) ?? null)

  const look = (): void => {
    const card = ref.current
    if (!card) {
      return
    }
    const now = performance.now()
    const own = now - ownScrollAt.current <= OWN_SCROLL_MS
    const view = card.ownerDocument.defaultView?.visualViewport
    const pan = { top: view?.offsetTop ?? 0, left: view?.offsetLeft ?? 0 }
    const scrolled = { ...pan }
    for (let box = card.parentElement; box; box = box.parentElement) {
      scrolled.top += box.scrollTop
      scrolled.left += box.scrollLeft
    }
    const next = new Map<HTMLButtonElement, Spot>()
    for (const button of card.querySelectorAll('button')) {
      const rect = button.getBoundingClientRect()
      const seen = { top: rect.top - pan.top, left: rect.left - pan.left }
      const page = { top: seen.top + scrolled.top, left: seen.left + scrolled.left }
      const label = labelOf(button)
      const last = spots.current.get(button)
      const still =
        last?.label === label && (!apart(last.seen, seen) || (own && !apart(last.page, page)))
      next.set(button, { seen, page, label, since: still ? last.since : now })
    }
    spots.current = next
  }

  useEffect(() => {
    const doc = ref.current?.ownerDocument
    if (!doc) {
      return
    }
    look()
    const onDown = (event: PointerEvent): void => {
      look()
      down.current = { button: aimedAt(event.target), at: performance.now() }
    }
    const onFinger = (): void => {
      ownScrollAt.current = performance.now()
    }
    const onScroll = (event: Event): void => {
      const { target } = event
      if (!(target instanceof Node) || !target.contains(ref.current)) {
        return
      }
      look()
      // Why: a fling goes on after the finger has left; each step of it carries the next one.
      if (performance.now() - ownScrollAt.current <= OWN_SCROLL_MS) {
        onFinger()
      }
    }
    const timer = setInterval(() => {
      if (!doc.hidden) {
        look()
      }
    }, LOOK_MS)
    const options = { capture: true, passive: true }
    doc.addEventListener('pointerdown', onDown, options)
    doc.addEventListener('touchmove', onFinger, options)
    doc.addEventListener('wheel', onFinger, options)
    doc.addEventListener('scroll', onScroll, options)
    return () => {
      clearInterval(timer)
      doc.removeEventListener('pointerdown', onDown, options)
      doc.removeEventListener('touchmove', onFinger, options)
      doc.removeEventListener('wheel', onFinger, options)
      doc.removeEventListener('scroll', onScroll, options)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (holds === 0) {
      return
    }
    const timer = setTimeout(() => setHolds(0), HELD_MS)
    return () => clearTimeout(timer)
  }, [holds])

  const onClickCapture = (event: React.MouseEvent<HTMLElement>): void => {
    const button = buttonAt(event.target)
    // Why: detail 0 is a key press on a focused button; nothing slid under a key.
    if (!button || event.detail === 0) {
      return
    }
    look()
    const now = performance.now()
    const pressed = down.current ?? { button, at: now }
    down.current = null
    const again = taken.current?.button === button && now - taken.current.at < STEADY_SETTLE_MS
    const spot = spots.current.get(button)
    // A move after the finger went down is later than the press, so it fails here too.
    if (
      !again &&
      spot &&
      pressed.button === button &&
      pressed.at - spot.since >= STEADY_SETTLE_MS
    ) {
      taken.current = { button, at: now }
      setHolds(0)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    // The second tap of a double tap is not an answer, and needs no words.
    if (!again) {
      if (spot) {
        spot.since = now
      }
      setHolds((count) => count + 1)
    }
  }

  return { ref, onClickCapture, held: holds > 0 }
}
