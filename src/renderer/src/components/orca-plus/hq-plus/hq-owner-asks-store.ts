// Custom build (owner-asks, F1 25.12): the owner's messages and their answers, read once for the whole
// window: the Feed's outline and the watcher that tells when an answer was read.
import { useSyncExternalStore } from 'react'
import { hqOwnerAskOutcome, type HqOwnerAskSeen } from '../../../../../shared/hq-owner-asks'
import { subscribeHqChatsInView } from '../hq/hq-chat-in-view'

const EVERY_MS = 5_000
const NONE: readonly HqOwnerAskSeen[] = []

let asks = NONE
/** Null until the host has said it, or when it is too old to know. */
let shown: boolean | null = null
let timer: number | undefined
let run = 0
const listeners = new Set<() => void>()

function show(next: readonly HqOwnerAskSeen[], on = shown): void {
  if (on !== shown || JSON.stringify(next) !== JSON.stringify(asks)) {
    asks = next
    shown = on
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
      const result = response.result as { shown?: boolean; asks?: HqOwnerAskSeen[] } | null
      show(result?.asks ?? NONE, result?.shown ?? null)
    }
  } catch {
    // The journal opens a moment after the window, and an older host has no such method: keep what is known.
  }
}
const readNow = (): void => void read()
/** Off, there is nothing to follow; the window asks again when it is shown. */
const readAgain = (): void => {
  if (shown !== false) {
    readNow()
  }
}
let stopInView: (() => void) | undefined

export function subscribeHqOwnerAsks(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    readNow()
    timer = window.setInterval(readAgain, EVERY_MS)
    // Why: he wrote and left the chat; its outline should be there as he looks back at the Feed.
    stopInView = subscribeHqChatsInView(readAgain)
    document.addEventListener('visibilitychange', readNow)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      window.clearInterval(timer)
      stopInView?.()
      document.removeEventListener('visibilitychange', readNow)
      run++
    }
  }
}

export const hqOwnerAsksNow = (): readonly HqOwnerAskSeen[] => asks

const shownNow = (): boolean => shown === true
export const useHqOwnerAsksShown = (): boolean =>
  useSyncExternalStore(subscribeHqOwnerAsks, shownNow, shownNow)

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
