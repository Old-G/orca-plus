// Custom build (oge-hint): one shared read of OGE's hints while any incoming card is on screen.
import { useSyncExternalStore } from 'react'
import type { OgeHint, OgeHints } from '../../../../../shared/oge-hint'

const EVERY_MS = 15_000
const NONE: OgeHints = {}

let hints = NONE
let timer: number | undefined
let run = 0
const listeners = new Set<() => void>()

function show(next: OgeHints): void {
  if (JSON.stringify(next) !== JSON.stringify(hints)) {
    hints = next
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
  let next = NONE
  try {
    const response = await window.api.runtime.call({ method: 'hq.ogeHints' })
    if (response.ok) {
      next = (response.result as { hints?: OgeHints } | null)?.hints ?? NONE
    }
  } catch {
    // An older host has no such method: the card stays as it was.
  }
  if (mine === run) {
    show(next)
  }
}
const readNow = (): void => void read()

function subscribe(listener: () => void): () => void {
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
      hints = NONE
    }
  }
}
const noSubscribe = (): (() => void) => () => {}

export function useOgeHint(key: string | null): OgeHint | null {
  const read = (): OgeHint | null => (key && Object.hasOwn(hints, key) ? hints[key]! : null)
  return useSyncExternalStore(key ? subscribe : noSubscribe, read, read)
}
