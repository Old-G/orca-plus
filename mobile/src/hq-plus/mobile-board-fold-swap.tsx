// Custom build (board-lead-motion, owner 22.12: «let it open smoothly, and close too»): two texts that take each
// other's place on the phone's Board. One progress folds one box and unfolds the other, so the row's height moves once.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue
} from 'react-native-reanimated'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'

// The Mac's ease-out.
const SWAP_TIMING = { duration: 180, easing: Easing.bezier(0, 0, 0.58, 1) }

export type MobileBoardFoldSwap = {
  /** 0 folded, 1 whole. */
  progress: SharedValue<number>
  whole: boolean
  /** Both texts are drawn until the motion ends. */
  moving: boolean
  onMeasured: (whole: boolean) => void
}

export function useMobileBoardFoldSwap(whole: boolean): MobileBoardFoldSwap {
  const reducedMotion = useReduceMotion()
  const progress = useSharedValue(whole ? 1 : 0)
  const measured = useRef({ folded: false, whole: false })
  const run = useRef(0)
  const [last, setLast] = useState(whole)
  const [moving, setMoving] = useState(false)
  if (last !== whole) {
    setLast(whole)
    setMoving(!reducedMotion)
  }
  const end = (ended: number): void => {
    // A motion that ended just as a press turned it round must not end the way back.
    if (ended === run.current) {
      setMoving(false)
    }
  }
  const start = (): void => {
    const current = ++run.current
    progress.value = withTiming(whole ? 1 : 0, SWAP_TIMING, (finished) => {
      if (finished) {
        runOnJS(end)(current)
      }
    })
  }
  useEffect(() => {
    run.current += 1
    const target = whole ? 'whole' : 'folded'
    if (!moving) {
      progress.value = whole ? 1 : 0
      measured.current[whole ? 'folded' : 'whole'] = false
    } else if (measured.current[target]) {
      start()
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `start` is new each render; `whole` names it.
  }, [moving, whole, progress])
  return {
    progress,
    whole,
    moving,
    onMeasured: (side) => {
      const key = side ? 'whole' : 'folded'
      const isFirst = !measured.current[key]
      measured.current[key] = true
      // Why wait for it: the text that comes has no height to grow to until it is laid out.
      if (isFirst && moving && side === whole) {
        start()
      }
    }
  }
}

export function MobileBoardFoldBox({
  swap: { progress, whole, moving, onMeasured },
  side,
  children
}: {
  swap: MobileBoardFoldSwap
  /** True for the whole text's box. */
  side: boolean
  children: ReactNode
}) {
  const natural = useSharedValue(0)
  // A box drawn at rest takes its content's height until it is measured; one that comes in starts at none.
  const [sized, setSized] = useState(moving)
  // The page bundle has no worklet plugin, so web mappers read only the dependency list.
  const style = useAnimatedStyle(() => {
    const part = side ? progress.value : 1 - progress.value
    return sized ? { height: natural.value * part, opacity: part } : {}
  }, [natural, progress, side, sized])
  const isLeaving = moving && side !== whole
  return (
    <Animated.View
      style={[styles.box, style]}
      aria-hidden={isLeaving}
      accessibilityElementsHidden={isLeaving}
      importantForAccessibility={isLeaving ? 'no-hide-descendants' : 'auto'}
      pointerEvents={isLeaving ? 'none' : 'auto'}
    >
      <View
        style={sized && styles.contentMeasured}
        onLayout={({ nativeEvent }) => {
          natural.value = nativeEvent.layout.height
          setSized(true)
          onMeasured(side)
        }}
      >
        {children}
      </View>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  box: { overflow: 'hidden' },
  // Out of flow, or a phone measures it by the box around it, which starts at no height.
  contentMeasured: { position: 'absolute', top: 0, left: 0, right: 0 }
})
