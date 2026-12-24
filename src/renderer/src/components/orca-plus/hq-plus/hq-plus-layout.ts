// Custom build (hq-plus-two-screens, owner 24.12): HQ+ has Headquarters, Board and Map. A per-device
// choice, remembered in this browser profile; a choice of a removed screen (current, work, metro) and no
// choice open Board. Switching needs no restart.
import { useSyncExternalStore } from 'react'

/** The screens HQ+ offers. */
export type HqPlusMode = 'headquarters' | 'board' | 'map'
/** Also names the screens nothing opens any more, while their code is still here (T51b removes it). */
export type HqPlusLayout = HqPlusMode | 'current' | 'work' | 'metro'

const KEY = 'orca-plus.hq-plus-layout'
const listeners = new Set<() => void>()

function read(): HqPlusMode {
  try {
    const saved = window.localStorage.getItem(KEY)
    return saved === 'headquarters' || saved === 'map' ? saved : 'board'
  } catch {
    return 'board'
  }
}

let current: HqPlusMode | null = null

export function hqPlusLayout(): HqPlusMode {
  current ??= read()
  return current
}

export function setHqPlusLayout(next: HqPlusMode): void {
  current = next
  try {
    window.localStorage.setItem(KEY, next)
  } catch {
    // Why: a profile without storage still switches for this session.
  }
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useHqPlusLayout(): HqPlusMode {
  return useSyncExternalStore(subscribe, hqPlusLayout, hqPlusLayout)
}

let approvalRequested = false
const approvalListeners = new Set<() => void>()

/** A click in the bell also targets Approve when the Board is loading or already open. */
export function revealBoardApproval(): void {
  approvalRequested = !approvalListeners.size
  for (const show of approvalListeners) {
    show()
  }
  setHqPlusLayout('board')
}

export function onBoardApproval(show: () => void): () => void {
  approvalListeners.add(show)
  if (approvalRequested) {
    approvalRequested = false
    show()
  }
  return () => {
    approvalListeners.delete(show)
  }
}
