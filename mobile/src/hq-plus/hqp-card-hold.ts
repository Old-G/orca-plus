// Custom build (phone-hq-cards): a card's own handle; types only, so the desktop's parity test can read them.
import type { HqPlusReplyDraft } from '../../../src/shared/hq-plus-question'

/** An unsent answer, with the question it was begun under. */
export type HqpReply = HqPlusReplyDraft & {
  /** Its chat's address and session: a chat may get an address between two questions. */
  readonly chats: readonly string[]
  /** On its way to the Mac. */
  readonly sending?: boolean
  /** It left with no answer from the Mac, so it may have arrived; no other question is offered it. */
  readonly unsure?: boolean
}

/** What was typed and picked on a card; `body` is the text it was typed for. */
export type HqpDraft = {
  /** The message as the owner last saw it here, so a card drawn anew still tells what changed. */
  seen?: string
  body?: string
  edit?: string | null
  note?: string
  reply?: HqpReply
  threadTs?: string | null
  workId?: string | null
  always?: boolean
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
}
