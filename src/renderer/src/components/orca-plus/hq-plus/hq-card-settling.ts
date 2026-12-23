// Custom build (hq-plus-instant): cards the owner just answered, off his eyes while the answer is
// written. One place for the feed, the popups and the To work panel: it outlives whichever was
// clicked, so a refusal is not lost with a closed panel and a second click finds the first at work.
import { useSyncExternalStore } from 'react'
import type React from 'react'
import type { HqPlusDone } from '../../../../../shared/hq-plus-log'
import type { HqPlusResult } from './hq-plus-actions'

/** The done action of an answer not confirmed yet: the card reads «sending», never «sent». */
export const HQ_CARD_SENDING = 'sending'
/** How long a confirmed card waits for the read that has it closed. */
const HOLD_MS = 60_000

type Settling = {
  settling: ReadonlyMap<string, { done: HqPlusDone }>
  /** Why a card is back, by card id. */
  errors: ReadonlyMap<string, string>
}

let state: Settling = { settling: new Map(), errors: new Map() }
const inFlight = new Set<string>()
/** Answered for good: main took the decision, so no stale read brings the card back. */
const final = new Set<string>()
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

/** Runs a card's answer; the card stays off for as long as it takes. */
export async function trackHqCard<T extends { ok: boolean }>(
  id: string,
  action: () => Promise<T>,
  { decides = false }: { decides?: boolean } = {}
): Promise<T> {
  inFlight.add(id)
  stopTimer(id)
  try {
    const result = await action()
    if (result.ok && decides) {
      final.add(id)
    }
    return result
  } finally {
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
  { decides, onFailed }: { decides?: boolean; onFailed?: (message: string) => void } = {}
): boolean {
  if (inFlight.has(id)) {
    return false
  }
  const fail = (message: string): void => {
    markHqCardSettling(id, null, message)
    onFailed?.(message)
  }
  // Why started before the card is marked: the mark must find it in flight, so no hold runs out.
  const written = trackHqCard(id, action, { decides })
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

export function isHqCardInFlight(id: string): boolean {
  return inFlight.has(id)
}

/** Off the owner's eyes: answered, and not refused. */
export function isHqCardSettling(id: string): boolean {
  return state.settling.has(id)
}

export function hqCardSettleError(id: string): string | null {
  return state.errors.get(id) ?? null
}

/** A read of the feed is in: a card it has closed needs no hold and no explanation any more. */
export function pruneHqCardSettling(open: ReadonlySet<string>): void {
  const settling = new Map(
    [...state.settling].filter(([id]) => open.has(id) || inFlight.has(id) || final.has(id))
  )
  const errors = new Map([...state.errors].filter(([id]) => open.has(id)))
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
  drop: (id: string) => void
} {
  const drafts = new Map<string, T>()
  return {
    read: (id) => drafts.get(id) ?? null,
    keep: (id, draft) => void drafts.set(id, draft),
    drop: (id) => void drafts.delete(id)
  }
}
