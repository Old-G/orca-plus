import { isIncomingReview } from './hq-incoming-review'
import { hqDmParts } from './hq-dm-burst-parts'
import { hqCaseAsks } from './hq-one-case-news'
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

/** What the person wrote, edited or took away since his answer, when that makes the quiet line a card again. */
export function hqAnsweredNews(before: HqIntake | null, now: HqIntake): string | null {
  if (!before || now.ownerAnswered || now.sent || now.taken || !hqAnsweredByHand(before)) {
    return null
  }
  const known = new Map(hqDmParts(before).map((part) => [part.ts, part]))
  const news = hqDmParts(now).flatMap((part) => {
    const was = known.get(part.ts)
    const brought = [
      ...part.links.filter((link) => !was?.links.includes(link)),
      ...part.files.filter((file) => !was?.files.includes(file))
    ]
    const words = was?.text === part.text ? '' : part.text.trim()
    const gone = [
      ...(was?.links.filter((link) => !part.links.includes(link)) ?? []),
      ...(was?.files.filter((file) => !part.files.includes(file)) ?? [])
    ]
    const said = hqCaseAsks(part) ? words || brought.join('\n') : ''
    return [said || (gone.length > 0 ? `Removed: ${gone.join(', ')}` : '')]
  })
  return news.filter(Boolean).join('\n') || null
}

/** hqAnsweredByHand for a bell row: one held for the owner's review is never quiet. */
export function hqBellAnsweredByHand(
  item: Pick<PulseInboxItem, 'kind' | 'refId' | 'doneAt' | 'actions'>
): boolean {
  if (item.kind !== HQ_INTAKE_KIND || item.doneAt !== null || isIncomingReview(item)) {
    return false
  }
  const card = readHqIntake(item.refId)
  return !!card && hqAnsweredByHand(card)
}
