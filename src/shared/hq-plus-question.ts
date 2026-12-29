// Custom build (hq-plus-ui, DQ1): which question an unsent answer was typed for. A chat may ask something
// else meanwhile, and the words must not answer that by themselves.
import { HQ_PHONE_UNSENT_SOURCE } from './hq-journal'
import type { HqPlusCard, HqPlusLogItem } from './hq-plus-log'
import { hqPlusQuestionOf, type HqPlusTranslate } from './hq-plus-card-words'

const QUESTION_MAX = 160

/** Unsent words and the ids of the question they were begun under; no ids: the chat asked nothing. */
export type HqPlusReplyDraft = { readonly text: string; readonly ids: readonly string[] }

/** The thread's latest question still open. */
export function hqPlusOpenQuestion(
  items: readonly HqPlusLogItem[],
  inThread: (item: HqPlusLogItem) => boolean
): HqPlusCard | null {
  return (
    items.findLast(
      (item): item is HqPlusCard =>
        item.kind === 'card' && item.type === 'move' && item.open && inThread(item)
    ) ?? null
  )
}

/** Every id one question goes by: its bell item's before the journal has it, the old chat's row after a handoff. */
export function hqPlusQuestionIds(card: HqPlusCard | null): readonly string[] {
  if (!card) {
    return []
  }
  const { entry, inbox } = card
  return [
    ...new Set([
      card.id,
      ...(inbox ? [`inbox:${inbox.id}`] : []),
      ...(entry?.refKind === 'inbox' && entry.refId ? [`inbox:${entry.refId}`] : []),
      ...((entry?.source === 'handoff' || entry?.source === HQ_PHONE_UNSENT_SOURCE) && entry.replyTo
        ? [entry.replyTo]
        : [])
    ])
  ]
}

export const hqPlusSameQuestion = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === 0 ? b.length === 0 : a.some((id) => b.includes(id))

export function hqPlusDraftMoved(draft: HqPlusReplyDraft, now: readonly string[]): boolean {
  return draft.text.trim() !== '' && !hqPlusSameQuestion(draft.ids, now)
}

/** Only an empty field takes the question on view: the owner may be typing as it changes. */
export function hqPlusDraftTyped(
  draft: HqPlusReplyDraft,
  text: string,
  now: readonly string[]
): HqPlusReplyDraft {
  if (!text.trim()) {
    return { text, ids: [] }
  }
  return { text, ids: draft.text.trim() ? draft.ids : now }
}

/** The same question under a new id keeps both, so a second handoff is followed too. */
export function hqPlusDraftFollowed(
  draft: HqPlusReplyDraft,
  now: readonly string[]
): HqPlusReplyDraft {
  const added = now.filter((id) => !draft.ids.includes(id))
  return !draft.text.trim() || added.length === 0 || hqPlusDraftMoved(draft, now)
    ? draft
    : { ...draft, ids: [...draft.ids, ...added] }
}

export function hqPlusMovedWords(
  question: HqPlusCard | null,
  t: HqPlusTranslate
): { note: string; adopt: string } {
  if (!question) {
    return {
      note: t(
        'auto.hqPlus.draftClosed',
        'The question you were answering is closed. Send is off until you choose.'
      ),
      adopt: t('auto.hqPlus.draftAsMessage', 'Use it as a message')
    }
  }
  const asked = hqPlusQuestionOf(question).trim()
  return {
    note: t(
      'auto.hqPlus.draftMoved',
      'You began this before the chat asked «{{question}}». Send is off until you choose.',
      { question: asked.length > QUESTION_MAX ? `${asked.slice(0, QUESTION_MAX)}…` : asked }
    ),
    adopt: t('auto.hqPlus.draftAnswer', 'Use it as the answer')
  }
}
