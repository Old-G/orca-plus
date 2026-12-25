// Custom build (oge-hint): one shared read of OGE's hints while any incoming card or the Router is on screen.
import { useEffect, useSyncExternalStore } from 'react'
import type { OgeWhy } from '../../../../../shared/oge-answer'
import type { OgeHint, OgeHints } from '../../../../../shared/oge-hint'
import { pulseBellChangeTouches } from '../../../../../shared/pulse-bell-change'

const EVERY_MS = 15_000
type Said = { hints: OgeHints; why: OgeWhy | null }
const NONE: Said = { hints: {}, why: null }

let said = NONE
let timer: number | undefined
let run = 0
const listeners = new Set<() => void>()

function show(next: Said): void {
  if (JSON.stringify(next) !== JSON.stringify(said)) {
    said = next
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
      const { hints = {}, why = null } = (response.result ?? {}) as Partial<Said>
      next = { hints, why }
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
      said = NONE
    }
  }
}
const noSubscribe = (): (() => void) => () => {}

export function useOgeHint(key: string | null): OgeHint | null {
  const read = (): OgeHint | null =>
    key && Object.hasOwn(said.hints, key) ? said.hints[key]! : null
  return useSyncExternalStore(key ? subscribe : noSubscribe, read, read)
}

const whyNow = (): OgeWhy | null => said.why

/** Why the cards are drawn the old way; read again with the cards, so the two do not disagree. */
export function useOgeWhy(): OgeWhy | null {
  useEffect(
    () =>
      window.api.pulseBell.onChanged((change) => {
        if (pulseBellChangeTouches(change, ['inbox'])) {
          readNow()
        }
      }),
    []
  )
  return useSyncExternalStore(subscribe, whyNow, whyNow)
}
