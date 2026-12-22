// Custom build (board-lead-motion, owner 22.12: «let it open smoothly, and close too»): two texts that take each
// other's place. One box folds while the other unfolds, on one curve, so the row's height moves once.
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react'

export function useHqPlusFoldSwap(whole: boolean): {
  /** Both texts are drawn until the motion ends; CSS owns the motion, reduced motion included. */
  moving: boolean
  folded: RefObject<HTMLSpanElement | null>
  whole: RefObject<HTMLSpanElement | null>
} {
  const foldedBox = useRef<HTMLSpanElement>(null)
  const wholeBox = useRef<HTMLSpanElement>(null)
  const [last, setLast] = useState(whole)
  const [moving, setMoving] = useState(false)
  if (last !== whole) {
    setLast(whole)
    setMoving(true)
  }
  useLayoutEffect(() => {
    if (!moving) {
      return
    }
    const running = [foldedBox.current, wholeBox.current].flatMap(
      (box) => box?.getAnimations?.() ?? []
    )
    if (running.length === 0) {
      setMoving(false)
      return
    }
    // A press mid-way cancels these and starts the way back, which this effect then follows.
    let current = true
    void Promise.allSettled(running.map((motion) => motion.finished)).then(() => {
      if (current) {
        setMoving(false)
      }
    })
    return () => {
      current = false
    }
  }, [moving, whole])
  return { moving, folded: foldedBox, whole: wholeBox }
}

export function HqPlusFoldBox({
  ref,
  open,
  moving,
  children
}: {
  ref: Ref<HTMLSpanElement>
  open: boolean
  moving: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <span
      ref={ref}
      className="hqw-fold"
      data-open={open}
      data-moving={moving || undefined}
      inert={!open}
    >
      <span>{children}</span>
    </span>
  )
}
