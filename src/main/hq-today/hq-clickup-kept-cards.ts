// Custom build (hq-router mode): a ClickUp card the mode held reached no chat, so a later change of its task
// must not replace it as it does a card whose chat has it.
import type { HqClickUpReviews } from '../../shared/hq-clickup-review'
import type { HqSlackScoutDecisions, HqSlackScoutDraft } from '../../shared/hq-slack-scout'
import { hqRouterMayForward } from './hq-router-mode'

export function hqKeptClickUpCards(
  drafts: readonly HqSlackScoutDraft[],
  decisions: HqSlackScoutDecisions,
  reviews: HqClickUpReviews,
  now: number
): Set<HqSlackScoutDraft> {
  return new Set(
    drafts.filter(
      (draft) =>
        draft.needsReview &&
        !decisions[draft.id] &&
        reviews[draft.clickupTaskId ?? '']?.cardId !== draft.id &&
        (draft.byHand || !hqRouterMayForward(Date.parse(draft.foundAt) || now))
    )
  )
}

/** The new card with the kept ones' words, taken out of `kept`; one that would not fit stays beside it. */
export function joinHqKeptClickUpCards(
  kept: Set<HqSlackScoutDraft>,
  card: HqSlackScoutDraft,
  quoteMax: number
): HqSlackScoutDraft {
  let joined = card
  for (const draft of kept) {
    const quote = [draft.quote, joined.quote].filter(Boolean).join('\n')
    // Why a quote: an attachment-only change is told by the card's own line, which a join would drop.
    if (
      draft.quote &&
      card.needsReview &&
      draft.clickupTaskId === card.clickupTaskId &&
      quote.length <= quoteMax
    ) {
      joined = { ...joined, quote, byHand: true }
      kept.delete(draft)
    }
  }
  return joined
}
