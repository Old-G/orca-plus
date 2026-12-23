// Custom build (hq-router mode): every send and chat start of the router's own asks here, right before it.
import {
  hqRouterModeOf,
  type HqRouterModeSettings,
  type HqRouterModeState
} from '../../shared/hq-router-mode'
import { HqRouterStopError } from './hq-router-start-result'

let read: (() => HqRouterModeSettings) | null = null

/** Bound before the first reader starts; unbound (tests) the router runs as it did without a mode. */
export function bindHqRouterMode(next: (() => HqRouterModeSettings) | null): void {
  read = next
}

export function hqRouterModeNow(): HqRouterModeState {
  try {
    return hqRouterModeOf(read ? read() : {})
  } catch {
    return { mode: 'unreadable', at: 0 }
  }
}

/** False for a card the owner places himself: one that came in Manual (`byHand`). */
export function hqRouterMaySend(card?: { byHand?: true }): boolean {
  return hqRouterModeNow().mode === 'auto' && !card?.byHand
}

export function requireHqRouterMaySend(card: { byHand?: true }): void {
  if (!hqRouterMaySend(card)) {
    throw new HqRouterStopError('manual')
  }
}

/** Whether something new said at `at` waits for the owner's press, now and after a return to Auto. */
export function hqRouterByHand(at: number = Date.now()): boolean {
  const { mode, at: picked } = hqRouterModeNow()
  return (mode !== 'auto' && mode !== 'off') || at < picked
}

/** An answer, MR comment or ClickUp change may go to its chat by itself. Why `off` too: the old router
 *  switch never stopped these. */
export function hqRouterMayForward(at: number = Date.now()): boolean {
  const { mode, at: picked } = hqRouterModeNow()
  return (mode === 'auto' || mode === 'off') && at >= picked
}

/** When an answer to a waiting was said: `repliedAt` is only when Orca+ read it. */
export function hqAnswerMayForward(answer: {
  replyTs?: string | null
  repliedAt?: number | null
}): boolean {
  const slack = /^\d{10}\.\d+$/.test(answer.replyTs ?? '')
  return hqRouterMayForward(
    slack ? Number(answer.replyTs) * 1000 : (answer.repliedAt ?? Date.now())
  )
}
