// Custom build (phone-hq-cards): a card decided on the phone's HQ view leaves at once and stays away; a
// refusal brings it back with the reason. Kept above the cards, as a card moves between the overview
// and a work's page, and what was typed must outlive that.
import { useSyncExternalStore } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HqChatContinuation } from '../../../src/shared/hq-chat-links'
import { hqPlusNotNowKey, type HqPlusCard } from '../../../src/shared/hq-plus-log'
import {
  hqPlusDraftFollowed,
  hqPlusDraftMoved,
  hqPlusDraftTyped,
  hqPlusQuestionIds,
  hqPlusSameQuestion
} from '../../../src/shared/hq-plus-question'
import { hqpActingCard } from './mobile-hq-plus-card-model'
import { HQ_PERMISSION_RESEND_SOURCE } from '../../../src/shared/pulse-permission'
import { HqpChatLine } from './hqp-chat-line'
import type { HqpCardHold, HqpDraft, HqpReply } from './hqp-card-hold'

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

/** Where an answer is typed: its question, and the chats whose words left from another question show there. */
type ReplyPlace = {
  ids: readonly string[]
  chats: readonly string[]
  /** The only question on view from its chat, so what was left of the last one shows here. */
  takesLeft: boolean
}

const replyKey = (place: ReplyPlace): string => `reply:${place.ids[0]}`

export function hqpReplyPlace(card: HqPlusCard, takesLeft: boolean): ReplyPlace {
  const acting = hqpActingCard(card)
  const talk = card.type === 'conversation'
  const session = acting.type === 'move' ? acting.sessionId : null
  return {
    ids: hqPlusQuestionIds(acting),
    chats: [session, talk ? card.id : null].filter((name) => name !== null),
    takesLeft: takesLeft || talk
  }
}

/** One thing the owner decides, under every id a read may list it by. */
type Ask = {
  keys: string[]
  /** Its own place among them; a talk folds several asks, so its place alone says which one it was. */
  id: string
  words: string
  /** The question it answers: its unsent answer goes with it, and no other. */
  question: readonly string[]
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
  return { keys: [key], id: key, words: key, question: [], approve: true, stays: false, chats: [] }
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
    question: hqPlusQuestionIds(hqpActingCard(card)),
    approve,
    createdAt: card.inbox?.createdAt,
    talk: talkOf(card),
    stays: (card.conversation?.parts.length ?? 0) > 1,
    chats: [card.id, ...(card.conversation?.parts.map((part) => part.id) ?? [])]
  }
}

export class HqpCardSettling {
  private readonly states = new Map<string, State>()
  private readonly drafts = new Map<string, HqpDraft>()
  private readonly chats = new Map<string, HqpChatPress>()
  private readonly line = new HqpChatLine()
  private readonly listeners = new Set<() => void>()
  private version = 0
  private replyVersion = 0

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly snapshot = (): number => this.version
  /** Apart from `snapshot`: a typed letter must not redraw the whole Board. */
  readonly replySnapshot = (): number => this.replyVersion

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

  private setReply(key: string, reply: HqpReply | undefined): void {
    if (reply) {
      this.drafts.set(key, { reply })
    } else {
      this.drafts.delete(key)
    }
    this.replyVersion++
    this.listeners.forEach((listener) => listener())
  }

  learnHandoffs(steps: readonly HqChatContinuation[]): void {
    if (this.line.learn(steps)) {
      this.replyVersion++
      this.tell()
    }
  }

  sameChat(a: HqPlusCard, b: HqPlusCard): boolean {
    return this.line.same(hqpReplyPlace(a, false).chats, hqpReplyPlace(b, false).chats)
  }

  private replies(): { key: string; reply: HqpReply }[] {
    return [...this.drafts].flatMap(([key, { reply }]) => (reply ? [{ key, reply }] : []))
  }

  private replyAt(place: ReplyPlace): { key: string; reply: HqpReply } | undefined {
    const all = this.replies()
    const line = this.line.behind(place.chats)
    return (
      all.findLast(({ reply }) => hqPlusSameQuestion(reply.ids, place.ids)) ??
      (place.takesLeft
        ? all.findLast(
            ({ reply }) =>
              !reply.sending && !reply.unsure && reply.chats.some((chat) => line.has(chat))
          )
        : undefined)
    )
  }

  reply(place: ReplyPlace): HqpReply | null {
    return this.replyAt(place)?.reply ?? null
  }

  typeReply(place: ReplyPlace, text: string): void {
    const at = this.replyAt(place)
    // Why: the send's success clears the words, and an edit made meanwhile would go with them.
    if (at?.reply.sending) {
      return
    }
    const typed = hqPlusDraftTyped(at?.reply ?? { text: '', ids: [] }, text, place.ids)
    const chats = [...new Set([...(at?.reply.chats ?? []), ...place.chats])]
    const unsure = at?.reply.unsure
    this.setReply(at?.key ?? replyKey(place), text.trim() ? { ...typed, chats, unsure } : undefined)
  }

  adoptReply(place: ReplyPlace): void {
    const at = this.replyAt(place)
    if (at) {
      // Why under this question: the question it was begun for may still be open, and gets words of its own.
      this.setReply(at.key, undefined)
      this.setReply(replyKey(place), { ...at.reply, ids: place.ids })
    }
  }

  /** The only way out for typed words: they go to the question they were begun for, once. */
  sendReply(place: ReplyPlace, send: (text: string) => void): void {
    const reply = this.reply(place)
    if (reply && !reply.sending && !hqPlusDraftMoved(reply, place.ids)) {
      send(reply.text)
    }
  }

  /** The question goes by a new id now, perhaps in the chat that took it over: the words stay as they are. */
  followReply(place: ReplyPlace): void {
    for (const { key, reply } of this.replies()) {
      if (!hqPlusSameQuestion(reply.ids, place.ids)) {
        continue
      }
      const { ids } = hqPlusDraftFollowed(reply, place.ids)
      const chats = [...new Set([...reply.chats, ...place.chats])]
      if (ids !== reply.ids || chats.length > reply.chats.length) {
        this.setReply(key, { ...reply, ids, chats })
      }
    }
  }

  private markReply(
    question: readonly string[],
    change: (reply: HqpReply) => HqpReply | undefined
  ): void {
    for (const { key, reply } of this.replies()) {
      if (question.length && hqPlusSameQuestion(reply.ids, question)) {
        this.setReply(key, change(reply))
      }
    }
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
        this.markReply(ask.question, (reply) => ({ ...reply, sending: true }))
        this.set(ask, { kind: 'sending' })
        return true
      },
      end: (reason) => {
        if (this.states.get(ask.id)?.kind !== 'sending') {
          return
        }
        if (reason !== null) {
          this.markReply(ask.question, (reply) => ({
            ...reply,
            sending: false,
            unsure: reply.unsure || reason === HQP_UNCONFIRMED
          }))
          this.set(ask, { kind: 'refused', reason })
          return
        }
        this.markReply(ask.question, () => undefined)
        this.drafts.delete(ask.words)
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
