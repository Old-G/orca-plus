// Custom build (phone-hq-cards): a card decided on the phone's HQ view leaves at once and stays away; a
// refusal brings it back with the reason. Kept above the cards, as a card moves between the overview
// and a work's page, and what was typed must outlive that.
import { useSyncExternalStore } from 'react'
import { hqPlusNotNowKey, type HqPlusCard } from '../../../src/shared/hq-plus-log'

/** After a success the card may show again only if the Mac still lists it this much later. */
const DONE_HOLD_MS = 60_000

type State =
  | { kind: 'sending' }
  | { kind: 'done'; until: number }
  | { kind: 'refused'; reason: string }

export type HqpDraft = { body?: string; edit?: string; note?: string; reply?: string }

export class HqpCardSettling {
  private readonly states = new Map<string, State>()
  private readonly drafts = new Map<string, HqpDraft>()
  private readonly listeners = new Set<() => void>()
  private version = 0

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly snapshot = (): number => this.version

  private set(key: string, state: State | null): void {
    if (state) {
      this.states.set(key, state)
    } else {
      this.states.delete(key)
    }
    this.version++
    this.listeners.forEach((listener) => listener())
  }

  hidden(card: HqPlusCard, now = Date.now()): boolean {
    const state = this.states.get(hqPlusNotNowKey(card))
    return state?.kind === 'sending' || (state?.kind === 'done' && now < state.until)
  }

  /** One card's own handle; every press of any of its buttons goes through `begin`. */
  of(card: HqPlusCard): HqpCardHold {
    const key = hqPlusNotNowKey(card)
    const state = this.states.get(key)
    return {
      reason: state?.kind === 'refused' ? state.reason : null,
      draft: this.drafts.get(key) ?? {},
      begin: () => {
        if (this.hidden(card)) {
          return false
        }
        this.set(key, { kind: 'sending' })
        return true
      },
      end: (reason) => {
        if (this.states.get(key)?.kind !== 'sending') {
          return
        }
        if (reason !== null) {
          this.set(key, { kind: 'refused', reason })
          return
        }
        this.drafts.delete(key)
        // Why: an approval is decided once; no later read can make it open again.
        const until = card.type === 'approve' ? Infinity : Date.now() + DONE_HOLD_MS
        this.set(key, { kind: 'done', until })
      },
      keep: (draft) => {
        this.drafts.set(key, { ...this.drafts.get(key), ...draft })
      },
      forget: () => {
        this.drafts.delete(key)
        if (this.states.get(key)?.kind === 'refused') {
          this.set(key, null)
        }
      }
    }
  }
}

export type HqpCardHold = {
  /** Why the last press did not go through. */
  reason: string | null
  draft: HqpDraft
  /** False when this card is already on its way: the press sends nothing. */
  begin: () => boolean
  /** Null when it went through. */
  end: (reason: string | null) => void
  keep: (draft: HqpDraft) => void
  forget: () => void
}

const never = (): (() => void) => () => {}
const zero = (): number => 0

/** Redraws the caller whenever a card leaves or comes back. */
export function useHqpCardSettling(settling: HqpCardSettling | undefined): void {
  useSyncExternalStore(
    settling?.subscribe ?? never,
    settling?.snapshot ?? zero,
    settling?.snapshot ?? zero
  )
}
