import { useRef } from 'react'
import type { GestureResponderEvent } from 'react-native'

const EDGE = 24
const SWIPE = 60

/** The one-hand swipes of HQ+: from the left edge back out of a layer or into ☰, and ☰ shut. */
export function useHqpSwipe({
  layer,
  onBack,
  drawer,
  onDrawer
}: {
  /** A panel or a project's screen lies over the view. */
  layer: boolean
  onBack: () => void
  drawer: boolean
  onDrawer: (open: boolean) => void
}) {
  const touch = useRef<{ x: number; y: number } | null>(null)
  const onTouchStart = (event: GestureResponderEvent): void => {
    const { pageX, pageY } = event.nativeEvent
    touch.current = { x: pageX, y: pageY }
  }
  const onTouchEnd = (event: GestureResponderEvent): void => {
    const start = touch.current
    touch.current = null
    if (!start) {
      return
    }
    const dx = event.nativeEvent.pageX - start.x
    if (Math.abs(event.nativeEvent.pageY - start.y) > SWIPE) {
      return
    }
    if (layer && start.x < EDGE * 2 && dx > SWIPE + 20) {
      onBack()
    } else if (!layer && !drawer && start.x < EDGE && dx > SWIPE) {
      onDrawer(true)
    } else if (drawer && dx < -SWIPE) {
      onDrawer(false)
    }
  }
  return { onTouchStart, onTouchEnd }
}
