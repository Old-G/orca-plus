// Custom build (hq-send-to-project): what this phone knows of each card sent to several projects. Kept above
// the cards, one for the whole Mac: a send outlives the view it was pressed in, and so must its hold.
import type { HqCardPart } from '../../../src/shared/hq-send-to-project'
import type { HqpCardSettling } from './hqp-card-settling'

/** Then a part still waiting, or a send with no answer, holds the card's other buttons no more. */
const HOLD_MAX_MS = 180_000
/** Longer than any two looks of an open card: what waits after it may be another attempt. */
const UNWATCHED_MS = 60_000

export type HqpPartsSaid =
  | { kind: 'error'; text: string }
  /** No answer came: told until the Mac says where the parts stand. */
  | { kind: 'unsure' }
  | { kind: 'unsent' }
  | { kind: 'edited'; names?: string[] }

export type HqpPartsState = {
  busy: boolean
  parts: readonly HqCardPart[] | null
  /** Since when a part has been waiting, as this phone saw it. */
  waitingFrom: number | null
  /** When the Mac last said where the parts stand. */
  lookedAt: number
  /** When a first send was left with no answer. */
  unansweredFrom: number | null
  said: HqpPartsSaid | null
}

const NONE: HqpPartsState = {
  busy: false,
  parts: null,
  waitingFrom: null,
  lookedAt: 0,
  unansweredFrom: null,
  said: null
}

/** Nothing else may decide the card: a lead may be taking it right now. */
export function hqpPartsHold({ busy, waitingFrom, unansweredFrom }: HqpPartsState): boolean {
  const from = waitingFrom ?? unansweredFrom
  return busy || (from !== null && Date.now() - from < HOLD_MAX_MS)
}

/** The hold counts from the attempt now waiting, not from the first one this card ever had. */
export function hqpPartsSeen(before: HqpPartsState, parts: readonly HqCardPart[]) {
  const now = Date.now()
  const waiting = parts.filter(({ state }) => state === 'waiting')
  const same =
    now - before.lookedAt < UNWATCHED_MS &&
    waiting.every(({ slug }) =>
      before.parts?.some((part) => part.slug === slug && part.state === 'waiting')
    )
  const from = (same && before.waitingFrom) || now
  return { parts, lookedAt: now, waitingFrom: waiting.length ? from : null, unansweredFrom: null }
}

export class HqpCardPartsStates {
  private readonly states = new Map<string, HqpPartsState>()
  private readonly listeners = new Set<() => void>()

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly get = (cardId: string | undefined): HqpPartsState =>
    (cardId ? this.states.get(cardId) : undefined) ?? NONE

  /** An empty change redraws the card, so a hold whose time is over is let go. */
  set(cardId: string, change: Partial<HqpPartsState>): void {
    this.states.set(cardId, { ...this.get(cardId), ...change })
    this.listeners.forEach((listener) => listener())
  }
}

const bySettling = new WeakMap<HqpCardSettling, HqpCardPartsStates>()

/** One beside each Mac's card holds, so it lives exactly as long as they do. */
export function hqpCardPartsStatesOf(settling: HqpCardSettling): HqpCardPartsStates {
  const states = bySettling.get(settling) ?? new HqpCardPartsStates()
  bySettling.set(settling, states)
  return states
}
