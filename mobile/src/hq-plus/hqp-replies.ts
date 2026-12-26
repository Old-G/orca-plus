// Custom build (DQ1): unsent answers on the phone, each kept once with the question it was begun under.
// A question may be on view in two places, so a card only reads its words here and never copies them.
import {
  hqPlusDraftFollowed,
  hqPlusDraftTyped,
  hqPlusSameQuestion,
  type HqPlusReplyDraft
} from '../../../src/shared/hq-plus-question'

type Kept = HqPlusReplyDraft & { readonly key: number; readonly chat: string | null }

/** `chat` is set only on the chat's own row, where words left from its last question show too. */
export type HqpReplyPlace = { ids: readonly string[]; chat: string | null; row: boolean }

export class HqpReplies {
  private kept: readonly Kept[] = []
  private keys = 0
  private readonly listeners = new Set<() => void>()

  constructor(private readonly sending: (ids: readonly string[]) => boolean) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly snapshot = (): readonly Kept[] => this.kept

  private set(kept: readonly Kept[]): void {
    this.kept = kept
    this.listeners.forEach((listener) => listener())
  }

  at({ ids, chat, row }: HqpReplyPlace): Kept | null {
    const own = this.kept.findLast((reply) => hqPlusSameQuestion(reply.ids, ids))
    if (own || !row || !chat) {
      return own ?? null
    }
    // Why not one on its way: it may have arrived, and must not be offered to another question.
    return this.kept.findLast((reply) => reply.chat === chat && !this.sending(reply.ids)) ?? null
  }

  type(place: HqpReplyPlace, text: string): void {
    const at = this.at(place)
    const others = this.kept.filter((reply) => reply.key !== at?.key)
    if (!text.trim()) {
      return this.set(others)
    }
    const typed = hqPlusDraftTyped(at ?? { text: '', ids: [] }, text, place.ids)
    this.set([...others, { ...typed, key: at?.key ?? ++this.keys, chat: at?.chat ?? place.chat }])
  }

  adopt(place: HqpReplyPlace): void {
    const at = this.at(place)
    this.set(
      this.kept.map((reply) => (reply.key === at?.key ? { ...reply, ids: place.ids } : reply))
    )
  }

  /** The question goes by a new id now; only the ids are written, so no view's old words come back. */
  follow(ids: readonly string[]): void {
    const next = this.kept.map((reply) => ({ ...reply, ...hqPlusDraftFollowed(reply, ids) }))
    if (next.some((reply, n) => reply.ids !== this.kept[n]?.ids)) {
      this.set(next)
    }
  }

  /** The question is settled: its words go, and only its. */
  settle(ids: readonly string[]): void {
    const left = this.kept.filter((reply) => !hqPlusSameQuestion(reply.ids, ids))
    if (left.length < this.kept.length) {
      this.set(left)
    }
  }
}
