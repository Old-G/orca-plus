// Custom build (hq-card-request): the one card or note HQ was asked to show, whatever room is chosen.
import { useEffect, useState } from 'react'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'

export type HqCardTarget = { inbox: (item: PulseInboxItem) => boolean } | { noteId: string }

// Why: a card may reach the bell before the feed's next read, which comes within 20 seconds.
const EXPIRES_MS = 30_000

let requested: HqCardTarget | null = null
let expiry: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<() => void>()

/** Replaces whatever was asked before; null drops it. */
export function requestHqCard(target: HqCardTarget | null): void {
  if (expiry) {
    clearTimeout(expiry)
  }
  expiry = target ? setTimeout(() => requestHqCard(null), EXPIRES_MS) : null
  requested = target
  listeners.forEach((listener) => listener())
}

export function useRequestedHqCard(): HqCardTarget | null {
  const [target, setTarget] = useState(requested)
  // Why not useSyncExternalStore: it would render ahead of the screen's own updates for the same ask.
  useEffect(() => {
    const update = (): void => setTarget(requested)
    update()
    listeners.add(update)
    return () => {
      listeners.delete(update)
    }
  }, [])
  return target
}
