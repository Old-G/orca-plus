// Custom build (hq-plus-phone-colours): which palette HQ+ wears on the Mac this phone reads. Until the
// Mac answers, or when it is too old to say, it is the Mac's own default. Kept while the app runs, so
// reopening HQ+ does not flash the default first.
import { useEffect, useSyncExternalStore } from 'react'
import { hqPlusPalette, type HqPlusPalette } from '../../../src/shared/hq-plus-palette'
import { hqSettingsRead } from '../hq/hq-operations'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import type { useHostClient } from '../transport/connection/host-client-hooks'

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

/** Asks the Mac on screen; a late answer from one just left must not recolour it. */
export function useHqpMacPaletteRead(client: ReturnType<typeof useHostClient>['client']): void {
  useEffect(() => {
    if (!client) {
      return
    }
    let current = true
    const take = (settings: Parameters<typeof takeHqpMacPalette>[0]): void => {
      if (current) {
        takeHqpMacPalette(settings)
      }
    }
    void runRpcOperation(client, hqSettingsRead).then(take, () => take(null))
    return () => {
      current = false
    }
  }, [client])
}
