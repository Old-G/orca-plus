// Custom build (hq-plus-phone-colours): which palette HQ+ wears on the Mac this phone reads. Until the
// Mac answers, or when it is too old to say, it is the Mac's own default. Kept while the app runs, so
// reopening HQ+ does not flash the default first.
import { useSyncExternalStore } from 'react'
import { hqPlusPalette, type HqPlusPalette } from '../../../src/shared/hq-plus-palette'

let chosen: HqPlusPalette = hqPlusPalette(null)
const listeners = new Set<() => void>()

export function takeHqpMacPalette(settings: { hqPlusPalette?: unknown } | null): void {
  const next = hqPlusPalette(settings)
  if (next !== chosen) {
    chosen = next
    listeners.forEach((listener) => listener())
  }
}

export function hqpMacPalette(): HqPlusPalette {
  return chosen
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useHqpMacPalette(): HqPlusPalette {
  return useSyncExternalStore(subscribe, hqpMacPalette, hqpMacPalette)
}
