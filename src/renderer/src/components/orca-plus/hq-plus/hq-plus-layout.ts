// Custom build (hq-plus-map): which layout HQ+ shows — the current one (feed in the middle, tabs on the
// right), Map (the room's map or the feed by tabs, the chat docked on the right) or Work (the chat tree on
// the whole screen, hq-plus-work-view) or Board (T5: the feed on the left, the chat tree with columns in the
// middle, the open chat on the right). A per-device choice,
// remembered in this browser profile; the current layout is the default. Switching needs no restart.
import { useSyncExternalStore } from 'react'

export type HqPlusLayout = 'headquarters' | 'current' | 'board' | 'map' | 'work' | 'metro'

const KEY = 'orca-plus.hq-plus-layout'
const listeners = new Set<() => void>()

function read(): HqPlusLayout {
  try {
    const saved = window.localStorage.getItem(KEY)
    return saved === 'headquarters' ||
      saved === 'board' ||
      saved === 'map' ||
      saved === 'work' ||
      saved === 'metro'
      ? saved
      : 'current'
  } catch {
    return 'current'
  }
}

let current: HqPlusLayout | null = null

export function hqPlusLayout(): HqPlusLayout {
  current ??= read()
  return current
}

export function setHqPlusLayout(next: HqPlusLayout): void {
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

export function useHqPlusLayout(): HqPlusLayout {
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
