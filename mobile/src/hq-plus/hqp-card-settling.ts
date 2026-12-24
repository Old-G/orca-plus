// Custom build (phone-hq-cards): a card decided on the phone's HQ view leaves at once and stays away; a
// refusal brings it back with the reason. Kept above the cards, as a card moves between the overview
// and a work's page, and what was typed must outlive that.
import { useState, useSyncExternalStore } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hqPlusNotNowKey, type HqPlusCard } from '../../../src/shared/hq-plus-log'

/** After a success the card may show again only if the Mac still lists it this much later. */
const DONE_HOLD_MS = 60_000
export const HQP_OFFLINE = 'Not sent: no connection to your Mac. Try again once it is back.'
export const HQP_UNCONFIRMED =
  'Unconfirmed: no answer from your Mac. Check there before you send it again.'

type State =
  | { kind: 'sending' }
  | { kind: 'done'; until: number; createdAt?: number; talk?: string }
  | { kind: 'refused'; reason: string }

export type HqpDraft = { body?: string; edit?: string; note?: string; reply?: string }

/** What a folded conversation asks now: another part or a newer message is another ask. */
function talkOf(card: HqPlusCard): string | undefined {
  return card.type === 'conversation' ? `${card.inbox?.id}:${card.at}` : undefined
}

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

  private set(card: HqPlusCard, state: State | null): void {
    for (const key of [hqPlusNotNowKey(card), card.id]) {
      if (state) {
        this.states.set(key, state)
      } else {
        this.states.delete(key)
      }
    }
    this.version++
    this.listeners.forEach((listener) => listener())
  }

  hidden(card: HqPlusCard, now = Date.now()): boolean {
    // Why card.id: between two reads the journal row may stand alone, its bell item already done.
    const state = this.states.get(hqPlusNotNowKey(card)) ?? this.states.get(card.id)
    if (state?.kind === 'done') {
      // Why: a card opened again keeps its id and gets a new time.
      const reopened =
        card.type !== 'approve' &&
        ((card.inbox?.createdAt ?? 0) > (state.createdAt ?? Infinity) ||
          talkOf(card) !== state.talk)
      return now < state.until && !reopened
    }
    return state?.kind === 'sending'
  }

  /** One card's own handle; every press of any of its buttons goes through `begin`. */
  of(card: HqPlusCard, client: RpcClient | null): HqpCardHold {
    const key = hqPlusNotNowKey(card)
    const state = this.states.get(key)
    return {
      reason: state?.kind === 'refused' ? state.reason : null,
      draft: () => this.drafts.get(key) ?? {},
      begin: () => {
        if (this.hidden(card)) {
          return false
        }
        // Why: a request made without a link waits for one unseen, its card already gone.
        if (client && client.getState() !== 'connected') {
          this.set(card, { kind: 'refused', reason: HQP_OFFLINE })
          return false
        }
        this.set(card, { kind: 'sending' })
        return true
      },
      end: (reason) => {
        if (this.states.get(key)?.kind !== 'sending') {
          return
        }
        if (reason !== null) {
          this.set(card, { kind: 'refused', reason })
          return
        }
        this.drafts.delete(key)
        // Why: an approval is decided once; no later read can make it open again.
        const until = card.type === 'approve' ? Infinity : Date.now() + DONE_HOLD_MS
        this.set(card, {
          kind: 'done',
          until,
          createdAt: card.inbox?.createdAt,
          talk: talkOf(card)
        })
      },
      keep: (draft) => {
        this.drafts.set(key, { ...this.drafts.get(key), ...draft })
      },
      read: () => {
        if (this.states.get(key)?.kind === 'refused') {
          this.set(card, null)
        }
      },
      forget: () => {
        this.drafts.delete(key)
      }
    }
  }
}

export type HqpDraftWords = Pick<HqpCardHold, 'draft' | 'keep' | 'forget'>

/** Typed text by held message: its line and its card take each other's place between two reads. */
export function hqpWordsByDraft(): (draftId: string) => HqpDraftWords {
  const drafts = new Map<string, HqpDraft>()
  return (draftId) => ({
    draft: () => drafts.get(draftId) ?? {},
    keep: (draft) => {
      drafts.set(draftId, { ...drafts.get(draftId), ...draft })
    },
    forget: () => {
      drafts.delete(draftId)
    }
  })
}

export type HqpCardHold = {
  /** Why the last press did not go through. */
  reason: string | null
  draft: () => HqpDraft
  /** False when this card is already on its way: the press sends nothing. */
  begin: () => boolean
  /** Null when it went through. */
  end: (reason: string | null) => void
  keep: (draft: HqpDraft) => void
  /** The reason gave way to a fresh look at the card. */
  read: () => void
  forget: () => void
}

const never = (): (() => void) => () => {}
const zero = (): number => 0

/** Redraws the caller whenever a card leaves or comes back; the number changes with every such move. */
export function useHqpCardSettling(settling: HqpCardSettling | undefined): number {
  return useSyncExternalStore(
    settling?.subscribe ?? never,
    settling?.snapshot ?? zero,
    settling?.snapshot ?? zero
  )
}

/** A typed answer: it outlives its card while the screen holds one for it. */
export function useHeldReply(hold: HqpCardHold | undefined) {
  const [text, setText] = useState(hold?.draft().reply ?? '')
  return {
    text,
    type: (value: string): void => {
      setText(value)
      hold?.keep({ reply: value })
    },
    clear: () => setText('')
  }
}
