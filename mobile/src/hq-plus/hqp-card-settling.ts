// Custom build (phone-hq-cards): a card decided on the phone's HQ view leaves at once and stays away; a
// refusal brings it back with the reason. Kept above the cards, as a card moves between the overview
// and a work's page, and what was typed must outlive that.
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hqPlusNotNowKey, type HqPlusCard } from '../../../src/shared/hq-plus-log'
import { hqPlusDraftMoved, hqPlusQuestionIds } from '../../../src/shared/hq-plus-question'
import { HqpReplies } from './hqp-replies'
import { HQ_PERMISSION_RESEND_SOURCE } from '../../../src/shared/pulse-permission'
import type { HqpCardHold, HqpDraft } from './hqp-card-hold'

/** After a success the card may show again only if the Mac still lists it this much later. */
const DONE_HOLD_MS = 60_000
export const HQP_OFFLINE = 'Not sent: no connection to your Mac. Try again once it is back.'
export const HQP_UNCONFIRMED =
  'Unconfirmed: no answer from your Mac. Check there before you send it again.'

type State =
  | { kind: 'sending' }
  | { kind: 'done'; until: number; id: string; createdAt?: number; talk?: string }
  | { kind: 'refused'; reason: string }

/** «To chat» on one card; it decides nothing, so it never holds the card. */
export type HqpChatPress = { busy: boolean; error: string | null; opened: boolean }
const NO_CHAT_PRESS: HqpChatPress = { busy: false, error: null, opened: false }

/** What a folded conversation asks now: another part or a newer message is another ask. */
function talkOf(card: HqPlusCard): string | undefined {
  return card.type === 'conversation' ? `${card.inbox?.id}:${card.at}` : undefined
}

/** One thing the owner decides, under every id a read may list it by. */
type Ask = {
  keys: string[]
  /** Its own place among them; a talk folds several asks, so its place alone says which one it was. */
  id: string
  words: string
  /** Every id of the questions it settles; their unsent answers go with it. */
  questions: readonly string[]
  approve: boolean
  createdAt?: number
  talk?: string
  /** A talk with other open parts stays in sight when one of them is decided elsewhere. */
  stays: boolean
  /** The cards whose «To chat» shows here. */
  chats: string[]
}

function heldAsk(draftId: string): Ask {
  const key = `draft:${draftId}`
  return { keys: [key], id: key, words: key, questions: [], approve: true, stays: false, chats: [] }
}

function askOf(card: HqPlusCard): Ask {
  const approve = card.type === 'approve'
  const draftId = !approve
    ? null
    : card.inbox?.kind === 'outgoing-approval'
      ? card.inbox.refId
      : card.entry?.refKind === 'draft'
        ? card.entry.refId
        : null
  // Why not «Send again»: the request it follows was decided for good, and would hide it with it.
  const again = card.entry?.source === HQ_PERMISSION_RESEND_SOURCE
  const held = draftId && !again ? heldAsk(draftId).keys : []
  const own = hqPlusNotNowKey(card)
  // Why card.id: between two reads the journal row may stand alone, its bell item already done.
  const keys = [own, card.id, ...(card.inbox ? [`inbox:${card.inbox.id}`] : []), ...held]
  return {
    keys: [...new Set(keys)],
    id: card.id,
    words: held[0] ?? own,
    questions: [card, ...(card.conversation?.parts ?? [])].flatMap(hqPlusQuestionIds),
    approve,
    createdAt: card.inbox?.createdAt,
    talk: talkOf(card),
    stays: (card.conversation?.parts.length ?? 0) > 1,
    chats: [card.id, ...(card.conversation?.parts.map((part) => part.id) ?? [])]
  }
}

export class HqpCardSettling {
  private readonly states = new Map<string, State>()
  readonly replies = new HqpReplies(
    (ids) => this.sending(ids),
    (ids) => this.sending(ids) || this.refusal(ids) === HQP_UNCONFIRMED
  )
  private readonly drafts = new Map<string, HqpDraft>()
  private readonly chats = new Map<string, HqpChatPress>()
  private readonly listeners = new Set<() => void>()
  private version = 0

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly snapshot = (): number => this.version

  private set(ask: Ask, state: State): void {
    for (const key of ask.keys) {
      this.states.set(key, state)
    }
    this.tell()
  }

  private tell(): void {
    this.version++
    this.listeners.forEach((listener) => listener())
  }

  /** A press on this question is on its way to the Mac. */
  sending(ids: readonly string[]): boolean {
    return ids.some((id) => this.states.get(id)?.kind === 'sending')
  }

  /** Why the last press on this question did not go through. */
  refusal(ids: readonly string[]): string | null {
    const refused = ids.map((id) => this.states.get(id)).find((state) => state?.kind === 'refused')
    return refused?.kind === 'refused' ? refused.reason : null
  }

  chatPress(cardId: string): HqpChatPress {
    return this.chats.get(cardId) ?? NO_CHAT_PRESS
  }

  /** `open` resolves with why no chat opened, or null. Kept here, as the card may be left meanwhile. */
  async pressChat(cardId: string, open: () => Promise<string | null>): Promise<void> {
    if (this.chatPress(cardId).busy) {
      return
    }
    const set = (press: HqpChatPress): void => {
      this.chats.set(cardId, press)
      this.tell()
    }
    set({ busy: true, error: null, opened: false })
    const error = await open()
    set({ busy: false, error, opened: error === null })
  }

  private taken(ask: Ask, keys: readonly string[], now = Date.now()): boolean {
    return keys.some((key) => {
      const state = this.states.get(key)
      if (state?.kind === 'done') {
        // Why: a card opened again keeps its id and gets a new time.
        const reopened =
          !ask.approve &&
          ((ask.createdAt ?? 0) > (state.createdAt ?? Infinity) ||
            // Under a key two kinds of card share, only two talks can be told apart.
            (ask.talk !== state.talk && (state.id === ask.id || (!!ask.talk && !!state.talk))))
        return now < state.until && !reopened
      }
      return state?.kind === 'sending'
    })
  }

  hidden(card: HqPlusCard, now = Date.now()): boolean {
    const ask = askOf(card)
    return this.taken(ask, ask.stays ? [ask.id] : ask.keys, now)
  }

  /** Whether a press on this card would be refused: the rule of `begin`, without beginning. */
  begun(card: HqPlusCard): boolean {
    const ask = askOf(card)
    return this.taken(ask, ask.keys)
  }

  /** A held message the Mac lists without a card. */
  heldHidden(draftId: string): boolean {
    const ask = heldAsk(draftId)
    return this.taken(ask, ask.keys)
  }

  /** One card's own handle; every press of any of its buttons goes through `begin`. */
  of(card: HqPlusCard, client: RpcClient | null): HqpCardHold {
    return this.hold(askOf(card), client)
  }

  ofHeld(draftId: string, client: RpcClient | null): HqpCardHold {
    return this.hold(heldAsk(draftId), client)
  }

  private hold(ask: Ask, client: RpcClient | null): HqpCardHold {
    const refused = ask.keys
      .map((key) => this.states.get(key))
      .find((state) => state?.kind === 'refused')
    return {
      reason: refused?.kind === 'refused' ? refused.reason : null,
      draft: () => this.drafts.get(ask.words) ?? {},
      begin: () => {
        if (this.taken(ask, ask.keys)) {
          return false
        }
        // Why: an older «To chat» outcome would contradict what this press ends with.
        for (const id of ask.chats) {
          if (!this.chatPress(id).busy) {
            this.chats.delete(id)
          }
        }
        // Why: a request made without a link waits for one unseen, its card already gone.
        if (client && client.getState() !== 'connected') {
          this.set(ask, { kind: 'refused', reason: HQP_OFFLINE })
          return false
        }
        this.set(ask, { kind: 'sending' })
        return true
      },
      end: (reason) => {
        if (this.states.get(ask.id)?.kind !== 'sending') {
          return
        }
        if (reason !== null) {
          this.set(ask, { kind: 'refused', reason })
          return
        }
        this.drafts.delete(ask.words)
        this.replies.settle(ask.questions)
        // Why: an approval is decided once; no later read can make it open again.
        const until = ask.approve ? Infinity : Date.now() + DONE_HOLD_MS
        this.set(ask, { kind: 'done', until, id: ask.id, createdAt: ask.createdAt, talk: ask.talk })
      },
      keep: (draft) => {
        this.drafts.set(ask.words, { ...this.drafts.get(ask.words), ...draft })
      }
    }
  }
}

const byHost = new Map<string, HqpCardSettling>()

/** One per Mac while the page lives: what was sent before the screen was left must not be sent again after. */
export function hqpCardSettlingOf(hostId: string | null | undefined): HqpCardSettling {
  const key = hostId ?? ''
  const settling = byHost.get(key) ?? new HqpCardSettling()
  byHost.set(key, settling)
  return settling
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

/** A typed answer: it outlives its card while the screen holds one for it, and stays with its question. */
export function useHeldReply(
  settling: HqpCardSettling | undefined,
  question: HqPlusCard,
  /** The chat's one question on its row: what was left of its last one shows here too. */
  row = false
) {
  const [alone] = useState(() => new HqpCardSettling())
  const held = settling ?? alone
  const { replies } = held
  useSyncExternalStore(replies.subscribe, replies.snapshot, replies.snapshot)
  const ids = hqPlusQuestionIds(question)
  useEffect(() => replies.follow(ids))
  const chats =
    question.type === 'move'
      ? [question.address, question.sessionId].filter((name) => name !== null)
      : []
  const place = { ids, chats, row }
  const reply = replies.at(place)
  const moved = !!reply && hqPlusDraftMoved(reply, ids)
  return {
    text: reply?.text ?? '',
    moved,
    /** Its words are on their way, perhaps from the row the question had before a handoff. */
    sending: !!reply && held.sending(reply.ids),
    /** What became of words begun for another question: they may have reached the Mac after all. */
    refusal: reply && moved ? held.refusal(reply.ids) : null,
    adopt: (): void => replies.adopt(place),
    type: (value: string): void => replies.type(place, value),
    clear: (): void => replies.settle(ids)
  }
}
