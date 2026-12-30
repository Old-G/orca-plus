import { isIncomingReview } from './hq-incoming-review'
import { HQ_INTAKE_KIND, readHqIntake, type HqIntake } from './hq-slack-intake'
import type { PulseInboxItem } from './pulse-types'

/** The owner's own words stand under every message of this open card: a quiet line, not a request. */
export function hqAnsweredByHand(card: HqIntake): boolean {
  const answered = card.ownerAnswered
  return (
    !!answered?.length &&
    card.directRequest === true &&
    card.venue === 'dm' &&
    !card.sent &&
    !card.taken &&
    !card.deliveryPending &&
    !card.waitingReview &&
    !card.aiVia &&
    !card.notMine?.length &&
    card.noChat?.stop !== 'rejected' &&
    [card.ts, ...(card.more ?? [])].every((ts) => answered.includes(ts))
  )
}

/** The same for a bell row: one held for the owner's review is never quiet. */
export function hqBellAnsweredByHand(
  item: Pick<PulseInboxItem, 'kind' | 'refId' | 'doneAt' | 'actions'>
): boolean {
  if (item.kind !== HQ_INTAKE_KIND || item.doneAt !== null || isIncomingReview(item)) {
    return false
  }
  const card = readHqIntake(item.refId)
  return !!card && hqAnsweredByHand(card)
}
