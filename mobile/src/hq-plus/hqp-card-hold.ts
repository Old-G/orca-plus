// Custom build (phone-hq-cards): a card's own handle; types only, so the desktop's parity test can read them.
/** What was typed and picked on a card; `body` is the text it was typed for. */
export type HqpDraft = {
  /** The message as the owner last saw it here, so a card drawn anew still tells what changed. */
  seen?: string
  body?: string
  edit?: string | null
  note?: string
  reply?: string
  /** The question the reply was begun under. */
  replyIds?: readonly string[]
  threadTs?: string | null
  workId?: string | null
  always?: boolean
}

export type HqpCardHold = {
  /** Why the last press did not go through. */
  reason: string | null
  draft: () => HqpDraft
  /** The last unsent answer to this chat, whichever of its questions it was for. */
  left: () => HqpDraft
  /** False when this card is already on its way: the press sends nothing. */
  begin: () => boolean
  /** Null when it went through. */
  end: (reason: string | null) => void
  keep: (draft: HqpDraft) => void
}
