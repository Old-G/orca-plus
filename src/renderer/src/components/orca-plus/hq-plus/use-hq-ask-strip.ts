// Custom build (owner-asks, F1): the strip's lines as the Board draws them, and the key to the next answer.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import {
  hqAskRowsHeld,
  hqOwnerAskStrip,
  type HqAskStrip
} from '../../../../../shared/hq-owner-ask-strip'
import { useHqOwnerAsks } from './hq-owner-asks-store'

/** A pointer that has rested this long is not on its way to a line. */
const AIMING_MS = 5_000

function useAimingAtTree(): boolean {
  const [aiming, setAiming] = useState(false)
  useEffect(() => {
    let timer: number | undefined
    const onMove = (event: PointerEvent): void => {
      window.clearTimeout(timer)
      const over = event.target instanceof Element && event.target.closest('.hqb-tree') !== null
      setAiming(over)
      if (over) {
        timer = window.setTimeout(() => setAiming(false), AIMING_MS)
      }
    }
    document.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointermove', onMove)
    }
  }, [])
  return aiming
}

/** While he aims at the tree no line joins, leaves or moves, here or below; only their states change. */
export function useHqAskStrip(now: number): HqAskStrip {
  const asks = useHqOwnerAsks()
  const next = useMemo(() => hqOwnerAskStrip(asks, now), [asks, now])
  const [stood, setStood] = useState(next)
  const aiming = useAimingAtTree()
  useEffect(() => {
    if (!aiming) {
      setStood(next)
    }
  }, [aiming, next])
  return useMemo(
    () =>
      aiming
        ? {
            rows: hqAskRowsHeld(stood.rows, next.rows),
            earlier: hqAskRowsHeld(stood.earlier, next.earlier),
            read: stood.read
          }
        : next,
    [aiming, stood, next]
  )
}

/** Works from the chat's own field too: he reads an answer there and goes on to the next. */
export function useHqNextAnswerKey(next: () => void): void {
  const keybindings = useAppStore((state) => state.keybindings)
  const activeModal = useAppStore((state) => state.activeModal)
  const latest = useRef(next)
  latest.current = next
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        activeModal !== 'none' ||
        !keybindingMatchesAction('hqPlus.nextAnswer', event, getShortcutPlatform(), keybindings) ||
        !document.querySelector('.hq-plus')?.checkVisibility() ||
        hasVisibleOverlay()
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      latest.current()
    }
    addAppKeyListener('keydown', onKey)
    return () => removeAppKeyListener('keydown', onKey)
  }, [keybindings, activeModal])
}
