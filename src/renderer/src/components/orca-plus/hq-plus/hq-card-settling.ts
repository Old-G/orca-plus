// Custom build (hq-plus-instant): cards the owner just answered, off his eyes while the answer is
// written. One place for the feed, the popups and the To work panel: it outlives whichever was
// clicked, so a refusal is not lost with a closed panel and a second click finds the first at work.
import { useState, useSyncExternalStore } from 'react'
import type React from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { HqPlusDone } from '../../../../../shared/hq-plus-log'
import type { HqPlusResult } from './hq-plus-actions'

/** The done action of an answer not confirmed yet: the card reads «sending», never «sent». */
export const HQ_CARD_SENDING = 'sending'
/** How long a confirmed card waits for the read that has it closed. */
const HOLD_MS = 60_000
/** How long an answer may stay unconfirmed before the owner is told. Not a failure: a delivery may
 *  lawfully take minutes more. */
export const HQ_ANSWER_WAIT_MS = 60_000

type Settling = {
  settling: ReadonlyMap<string, { done: HqPlusDone }>
  /** Why a card is back, by card id. */
  errors: ReadonlyMap<string, string>
}

let state: Settling = { settling: new Map(), errors: new Map() }
const inFlight = new Set<string>()
/** In flight past the wait: the card is back on screen, and what it showed waits here for the answer. */
const overdue = new Map<string, { done: HqPlusDone }>()
/** Answered for good: main took the decision, so no stale read brings the card back. */
const final = new Set<string>()
/** Per answer in flight: main still has it, so its wait starts anew. */
const stillWaits = new Map<string, () => void>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()
let screens = 0

export const hqInboxCardId = (itemId: string): string => `inbox:${itemId}`

function put(next: Settling): void {
  state = next
  for (const listener of listeners) {
    listener()
  }
}

function without<T>(map: ReadonlyMap<string, T>, id: string): ReadonlyMap<string, T> {
  return map.has(id) ? new Map([...map].filter(([key]) => key !== id)) : map
}

function stopTimer(id: string): void {
  clearTimeout(timers.get(id))
  timers.delete(id)
}

/** Shows the card settled; null takes that back, with the failure that brought the card back. */
export function markHqCardSettling(id: string, done: HqPlusDone | null, failure?: string): void {
  // Why: another action on a card brought back unanswered must not take its reason off.
  if (!done && failure === undefined && overdue.has(id)) {
    return
  }
  stopTimer(id)
  if (done && !inFlight.has(id)) {
    holdForRead(id)
  }
  put({
    settling: done ? new Map(state.settling).set(id, { done }) : without(state.settling, id),
    errors:
      failure === undefined ? without(state.errors, id) : new Map(state.errors).set(id, failure)
  })
}

function holdForRead(id: string): void {
  stopTimer(id)
  timers.set(
    id,
    setTimeout(() => {
      timers.delete(id)
      put({ ...state, settling: without(state.settling, id) })
    }, HOLD_MS)
  )
}

function noAnswerYet(): string {
  return translate(
    'auto.hqPlus.noAnswerYet',
    'No confirmation yet — check the chat before sending again.'
  )
}

function bringBackUnanswered(id: string, onOverdue?: () => void): void {
  const held = state.settling.get(id)
  if (!held) {
    return
  }
  overdue.set(id, held)
  put({
    settling: without(state.settling, id),
    errors: new Map(state.errors).set(id, noAnswerYet())
  })
  if (onOverdue) {
    onOverdue()
  } else if (!hqCardsWatched()) {
    // Why: with HQ+ closed meanwhile, nobody sees the card come back.
    toast(noAnswerYet())
  }
}

/** Main names an open chat that has the message and is yet to take it. That is not «no answer», however long
 *  the chat is busy: the card stays off the owner's eyes, or goes off again. For every check that finds so. */
export function hqCardStillWaits(id: string): void {
  stillWaits.get(id)?.()
}

/** Runs a card's answer. One that takes too long brings the card back, still locked, with the reason;
 *  a late success takes it off again. */
export async function trackHqCard<T extends { ok: boolean }>(
  id: string,
  action: () => Promise<T>,
  { decides = false, onOverdue }: { decides?: boolean; onOverdue?: () => void } = {}
): Promise<T> {
  inFlight.add(id)
  stopTimer(id)
  let watchdog: ReturnType<typeof setTimeout> | undefined
  const watch = (waitMs: number): void => {
    clearTimeout(watchdog)
    watchdog = setTimeout(() => bringBackUnanswered(id, onOverdue), waitMs)
  }
  const takeOffAgain = (): void => {
    const held = overdue.get(id)
    if (held) {
      put({
        settling: new Map(state.settling).set(id, held),
        errors: without(state.errors, id)
      })
    }
  }
  stillWaits.set(id, () => {
    takeOffAgain()
    overdue.delete(id)
    // Why longer: a hidden window runs its timers once a minute, the checks among them.
    watch(3 * HQ_ANSWER_WAIT_MS)
  })
  watch(HQ_ANSWER_WAIT_MS)
  try {
    const result = await action()
    if (result.ok && decides) {
      final.add(id)
    }
    if (result.ok) {
      takeOffAgain()
    }
    return result
  } finally {
    clearTimeout(watchdog)
    stillWaits.delete(id)
    overdue.delete(id)
    inFlight.delete(id)
    if (state.settling.has(id) && !final.has(id)) {
      holdForRead(id)
    }
  }
}

/** The whole click: the card goes at once, the answer is written behind it, a refusal brings the
 *  card back with its reason. False when an answer of this card is already on its way. */
export function settleHqCard(
  id: string,
  action: () => Promise<HqPlusResult>,
  {
    decides,
    onFailed,
    onOverdue
  }: {
    decides?: boolean
    onFailed?: (message: string) => void
    /** The card is back without an answer; for popups that have to be shown again. */
    onOverdue?: () => void
  } = {}
): boolean {
  if (refuseSecondHqAnswer(id)) {
    return false
  }
  const fail = (message: string): void => {
    markHqCardSettling(id, null, message)
    onFailed?.(message)
  }
  // Why started before the card is marked: the mark must find it in flight, so no hold runs out.
  const written = trackHqCard(id, action, { decides, onOverdue })
  markHqCardSettling(id, { by: 'action', action: HQ_CARD_SENDING, at: Date.now() })
  void written.then(
    (result) => {
      if (!result.ok) {
        fail(result.message)
      }
    },
    (cause: unknown) => fail(cause instanceof Error ? cause.message : String(cause))
  )
  return true
}

/** One answer per card, for a button that waits for it: a second press is told why it does nothing. */
export async function answerHqCardOnce(
  id: string,
  action: () => Promise<HqPlusResult>
): Promise<HqPlusResult> {
  if (refuseSecondHqAnswer(id)) {
    return {
      ok: false,
      message: translate('auto.hqPlus.alreadyAnswering', 'This card is already being answered.')
    }
  }
  return trackHqCard(id, action)
}

/** True when an answer of this card is already on its way; on a card brought back without one, the
 *  click also says why it sends nothing. */
export function refuseSecondHqAnswer(id: string): boolean {
  if (overdue.has(id)) {
    toast(noAnswerYet(), { id: `hq-card-unanswered-${id}` })
  }
  return inFlight.has(id)
}

/** Off the owner's eyes: answered, and not refused. */
export function isHqCardSettling(id: string): boolean {
  return state.settling.has(id)
}

/** Why this card is back: a late refusal replaces the reason on a card already drawn, and a feed read
 *  that forgets the reason leaves it there. */
export function useHqCardSettleError(ids: readonly string[]): string | null {
  const { errors } = useHqCardSettling()
  const live = ids.map((id) => errors.get(id)).find((reason) => reason !== undefined) ?? null
  const [last, setLast] = useState(live)
  if (live !== null && live !== last) {
    setLast(live)
  }
  return live ?? last
}

/** A read of the feed is in: a card it has closed needs no hold and no explanation any more. */
export function pruneHqCardSettling(open: ReadonlySet<string>): void {
  const settling = new Map(
    [...state.settling].filter(([id]) => open.has(id) || inFlight.has(id) || final.has(id))
  )
  const errors = new Map([...state.errors].filter(([id]) => open.has(id) || overdue.has(id)))
  if (settling.size !== state.settling.size || errors.size !== state.errors.size) {
    put({ settling, errors })
  }
}

export function onHqCardSettling(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useHqCardSettling(): Settling {
  return useSyncExternalStore(onHqCardSettling, () => state)
}

/** An HQ+ screen is up, so a card that comes back is seen there. */
export function watchHqCards(): () => void {
  screens += 1
  return () => {
    screens -= 1
  }
}

export function hqCardsWatched(): boolean {
  return screens > 0
}

/** For `onClickCapture` around buttons that take their own card or row away: the second click of a
 *  double click lands on what slid into its place, so it presses nothing. */
export function dropDoubleClick(event: React.MouseEvent): void {
  if (event.detail > 1 && event.target instanceof Element && event.target.closest('button')) {
    event.preventDefault()
    event.stopPropagation()
  }
}

/** What the owner typed and picked on a card, kept from the click until the answer is taken. */
export function heldHqDrafts<T>(): {
  read: (id: string) => T | null
  keep: (id: string, draft: T) => void
  /** Rewrites a draft already held, so a refused text never returns over a later edit. */
  follow: (id: string, draft: T) => void
  drop: (id: string) => void
} {
  const drafts = new Map<string, T>()
  return {
    read: (id) => drafts.get(id) ?? null,
    keep: (id, draft) => void drafts.set(id, draft),
    follow: (id, draft) => void (drafts.has(id) && drafts.set(id, draft)),
    drop: (id) => void drafts.delete(id)
  }
}
