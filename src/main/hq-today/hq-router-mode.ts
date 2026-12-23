// Custom build (hq-router mode): every send and chat start of the router's own asks here, right before it.
import {
  hqRouterModeOf,
  type HqRouterModeSettings,
  type HqRouterModeState
} from '../../shared/hq-router-mode'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { HqRouterStopError } from './hq-router-start-result'

type Bound = {
  read: () => HqRouterModeSettings
  save?: (update: HqRouterModeSettings) => void
}
let bound: Bound | null = null

/** Bound before the first reader starts; unbound (tests) the router runs as it did without a mode. */
export function bindHqRouterMode(read: Bound['read'] | null, save?: Bound['save']): void {
  bound = read ? { read, save } : null
}

export function hqRouterModeNow(): HqRouterModeState {
  try {
    return hqRouterModeOf(bound ? bound.read() : {})
  } catch {
    return { mode: 'unreadable', at: 0, unreadSince: null }
  }
}

/** False for a card the owner places himself: one that came in Manual or out of a pause (`byHand`). */
export function hqRouterMaySend(card?: { byHand?: true }): boolean {
  return hqRouterModeNow().mode === 'auto' && !card?.byHand
}

export function requireHqRouterMaySend(card: { byHand?: true }): void {
  if (!hqRouterMaySend(card)) {
    throw new HqRouterStopError('manual')
  }
}

/** Whether something new said at `at` waits for the owner's press, now and after a return to Auto. */
export function hqRouterByHand(at: number): boolean {
  const { mode, at: picked, unreadSince } = hqRouterModeNow()
  return (mode !== 'auto' && mode !== 'off') || unreadSince !== null || at < picked
}

/** An answer, MR comment or ClickUp change may go to its chat by itself. Why `off` too: the old router
 *  switch never stopped these. Not `unreadSince`: that is about cards the pause kept back. */
export function hqRouterMayForward(at: number = Date.now()): boolean {
  const { mode, at: picked } = hqRouterModeNow()
  return (mode === 'auto' || mode === 'off') && at >= picked
}

/** Nothing is read onto cards; what comes waits in its source or in the pause queue. */
export function hqRouterPaused(): boolean {
  return hqRouterModeNow().mode === 'pause'
}

/** How much further back the first read after a pause looks, so nothing said in it is too old. */
export function hqRouterPauseMs(now: number): number {
  const { unreadSince } = hqRouterModeNow()
  return unreadSince === null ? 0 : Math.max(0, now - unreadSince)
}

/** The messages of the pause are on cards. Skipped when the owner pressed again since `state` was read. */
export function hqRouterPauseRead(state: HqRouterModeState): void {
  const now = hqRouterModeNow()
  if (
    state.unreadSince !== null &&
    now.mode !== 'pause' &&
    now.mode === state.mode &&
    now.at === state.at &&
    now.unreadSince === state.unreadSince
  ) {
    bound?.save?.({ hqRouterUnreadSince: null })
  }
}

/** Fields of a card made at `now` from something said at `at`. */
export function hqRouterHandFields(
  at: number,
  now: number
): Pick<HqIntake, 'byHand' | 'releasedAt'> {
  return hqRouterByHand(at)
    ? { byHand: true, ...(hqRouterPauseMs(now) > 0 ? { releasedAt: now } : {}) }
    : {}
}
