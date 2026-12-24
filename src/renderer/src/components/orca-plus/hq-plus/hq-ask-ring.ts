// Custom build (owner-asks, F1, owner 25.12: «бордер должен уметь включаться и отключаться»): the outline
// around chats with an answer he has not read; off until he turns it on, kept per machine.
import { useSyncExternalStore } from 'react'

const KEY = 'orca-plus.hq-plus-ask-ring'
const listeners = new Set<() => void>()

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === 'on'
  } catch {
    return false
  }
}
let on = stored()

export function setHqAskRing(next: boolean): void {
  on = next
  try {
    localStorage.setItem(KEY, next ? 'on' : 'off')
  } catch {
    // Storage full or off: the choice holds until the window reloads.
  }
  for (const listener of listeners) {
    listener()
  }
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const now = (): boolean => on

export const useHqAskRing = (): boolean => useSyncExternalStore(subscribe, now, now)
