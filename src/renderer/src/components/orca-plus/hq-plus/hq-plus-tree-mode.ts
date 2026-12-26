// Custom build (P5, owner 25.12): the feed or Progress (P8, owner 26.12) beside the chat tree. A per-device choice,
// remembered in this browser profile; anything but a saved «progress» is the chats.
import { useSyncExternalStore } from 'react'

export type HqPlusTreeMode = 'chats' | 'progress'

const KEY = 'orca-plus.hq-plus-tree-mode'
const listeners = new Set<() => void>()
let current: HqPlusTreeMode | null = null

function read(): HqPlusTreeMode {
  try {
    return window.localStorage.getItem(KEY) === 'progress' ? 'progress' : 'chats'
  } catch {
    return 'chats'
  }
}

function hqPlusTreeMode(): HqPlusTreeMode {
  current ??= read()
  return current
}

export function setHqPlusTreeMode(next: HqPlusTreeMode): void {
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

export function useHqPlusTreeMode(): HqPlusTreeMode {
  return useSyncExternalStore(subscribe, hqPlusTreeMode, hqPlusTreeMode)
}
