// Custom build (hq-router mode): every send and chat start of the router's own asks here, right before it.
import {
  hqRouterModeOf,
  type HqRouterModeSettings,
  type HqRouterModeState
} from '../../shared/hq-router-mode'

let read: (() => HqRouterModeSettings) | null = null

/** Bound before the first reader starts; unbound (tests) the router runs as it did without a mode. */
export function bindHqRouterMode(next: (() => HqRouterModeSettings) | null): void {
  read = next
}

export function hqRouterModeNow(): HqRouterModeState {
  try {
    return hqRouterModeOf(read ? read() : {})
  } catch {
    return { mode: 'unreadable', at: 0, unreadSince: null }
  }
}

/** False for a card the owner places himself: one that came in Manual or out of a pause (`byHand`). */
export function hqRouterMaySend(card?: { byHand?: true }): boolean {
  return hqRouterModeNow().mode === 'auto' && !card?.byHand
}

/** Whether something new said at `at` waits for the owner's press, now and after a return to Auto. */
export function hqRouterByHand(at: number): boolean {
  const state = hqRouterModeNow()
  return state.mode !== 'auto' || state.unreadSince !== null || at < state.at
}
