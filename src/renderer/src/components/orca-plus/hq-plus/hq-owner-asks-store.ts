// Custom build (owner-asks, F1 25.12): the owner's messages and their answers, read once for the whole
// window: «Your questions», the tree's outline and the watcher that tells when an answer was read.
import { useSyncExternalStore } from 'react'
import {
  hqOwnerAskOutcome,
  hqOwnerAskUnread,
  type HqOwnerAskSeen
} from '../../../../../shared/hq-owner-asks'

const EVERY_MS = 5_000
const NONE: readonly HqOwnerAskSeen[] = []

let asks = NONE
let timer: number | undefined
let run = 0
const listeners = new Set<() => void>()

function show(next: readonly HqOwnerAskSeen[]): void {
  if (JSON.stringify(next) !== JSON.stringify(asks)) {
    asks = next
    for (const listener of listeners) {
      listener()
    }
  }
}

async function read(): Promise<void> {
  if (document.hidden) {
    return
  }
  const mine = ++run
  try {
    const response = await window.api.runtime.call({ method: 'hq.ownerAsks' })
    if (response.ok && mine === run) {
      show((response.result as { asks?: HqOwnerAskSeen[] } | null)?.asks ?? NONE)
    }
  } catch {
    // The journal opens a moment after the window, and an older host has no such method: keep what is known.
  }
}
const readNow = (): void => void read()

export function subscribeHqOwnerAsks(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    readNow()
    timer = window.setInterval(readNow, EVERY_MS)
    document.addEventListener('visibilitychange', readNow)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', readNow)
      run++
    }
  }
}

export const hqOwnerAsksNow = (): readonly HqOwnerAskSeen[] => asks

export const useHqOwnerAsks = (): readonly HqOwnerAskSeen[] =>
  useSyncExternalStore(subscribeHqOwnerAsks, hqOwnerAsksNow, hqOwnerAsksNow)

/** The chat has an answer to his message he has not read. */
export function useHqAnswerReady(sessionId: string | null): boolean {
  const ready = (): boolean =>
    sessionId !== null && asks.some((ask) => ask.sessionId === sessionId && hqOwnerAskUnread(ask))
  return useSyncExternalStore(subscribeHqOwnerAsks, ready, ready)
}

/** True once the host has it on disk; until then the answer stays unread. */
export async function noteHqAsksSeen(
  sessionId: string,
  seen: readonly HqOwnerAskSeen[]
): Promise<boolean> {
  const outcomes = seen.map((ask) => ({ askId: ask.askId, outcome: hqOwnerAskOutcome(ask) }))
  try {
    const response = await window.api.runtime.call({
      method: 'hq.askSeen',
      params: { sessionId, asks: outcomes }
    })
    if (!response.ok) {
      return false
    }
  } catch {
    return false
  }
  // Why: a read already on its way was made before this note and would bring the answer back as unread.
  run++
  const at = Date.now()
  show(
    asks.map((ask) =>
      ask.sessionId === sessionId &&
      outcomes.some((o) => o.askId === ask.askId && o.outcome === hqOwnerAskOutcome(ask))
        ? { ...ask, seenAt: at }
        : ask
    )
  )
  return true
}
