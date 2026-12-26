// Custom build (hq-plus-two-screens, owner 24.12): HQ+ has Headquarters, Board and Map. A per-device
// choice, remembered in this browser profile; any other saved choice and no choice
// open Board. Switching needs no restart.
import { useSyncExternalStore } from 'react'
import { setHqPlusTreeMode } from './hq-plus-tree-mode'

export type HqPlusMode = 'headquarters' | 'board' | 'map'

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

type BoardBlock = 'approve' | 'activity' | 'asks' | 'notes' | 'feed'
const revealed = new Set<BoardBlock>()
const revealListeners = new Map<BoardBlock, () => void>()
const requestListeners = new Set<() => void>()

/** Opens the Board with these blocks unfolded, whether it is already on screen or still loading. */
export function revealBoard(blocks: readonly BoardBlock[]): void {
  for (const block of blocks) {
    const show = revealListeners.get(block)
    if (show) {
      show()
    } else {
      // Why also on an open Board: a block with no rows for the thread on view mounts a moment later.
      revealed.add(block)
    }
  }
  // Why: Progress stands where these blocks are.
  setHqPlusTreeMode('chats')
  setHqPlusLayout('board')
  requestListeners.forEach((listener) => listener())
}

export function onBoardRevealRequested(listener: () => void): () => void {
  requestListeners.add(listener)
  return () => {
    requestListeners.delete(listener)
  }
}

/** Drops what no block took once the Board has drawn its rows: a later one keeps the owner's fold. */
export function dropBoardReveals(): void {
  revealed.clear()
}

export function onBoardReveal(block: BoardBlock, show: () => void): () => void {
  revealListeners.set(block, show)
  if (revealed.delete(block)) {
    show()
  }
  return () => {
    if (revealListeners.get(block) === show) {
      revealListeners.delete(block)
    }
  }
}
