// Custom build (P8): boxes that scroll sideways as one — each project's goals and the stage names over them.
import { useCallback, useRef } from 'react'

export function useSharedSideScroll(): (box: HTMLElement | null) => (() => void) | undefined {
  const boxes = useRef(new Set<HTMLElement>())
  const at = useRef(0)
  return useCallback((box) => {
    if (!box) {
      return undefined
    }
    const all = boxes.current
    const follow = (): void => {
      // Why: a box that was just moved reports it a frame later, and must not pull the others back.
      if (Math.abs(box.scrollLeft - at.current) < 1) {
        return
      }
      at.current = box.scrollLeft
      for (const other of all) {
        if (other !== box) {
          other.scrollLeft = at.current
        }
      }
    }
    all.add(box)
    box.scrollLeft = at.current
    box.addEventListener('scroll', follow, { passive: true })
    return () => {
      all.delete(box)
      box.removeEventListener('scroll', follow)
    }
  }, [])
}
