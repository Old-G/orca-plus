// Custom build (hq-router T8b): a 👾 folded into another card has no row of its own, so what the owner
// decided on that card is its decision too — also once the card's first message is older than a week.
import { hqIntakeKey, readHqIntake } from '../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../shared/pulse-types'
import { INBOX_GONE_ACTION } from '../orca-plus/pulse/pulse-inbox'
import type { HqMarkSightings } from './hq-intake-answers'

type DecidedRow = Pick<PulseInboxItem, 'dedupeKey' | 'refId' | 'doneAt' | 'doneAction'>

/** When the owner decided each folded message, by its key. A card the bell closed by itself (`gone`)
 *  decides nothing. Why no mention or direct card: it folds messages with no 👾, so one put on such a
 *  message is a first ask. A message with a card of its own, open or decided, goes by that card. */
export function hqBurstDecisions(rows: readonly DecidedRow[]): Map<string, number> {
  const decided = new Map<string, number>()
  const own = new Set<string | null>()
  for (const row of rows) {
    if (row.doneAt !== null && row.doneAction === INBOX_GONE_ACTION) {
      continue
    }
    own.add(row.dedupeKey)
    const card = row.doneAt === null ? null : readHqIntake(row.refId)
    if (row.doneAt === null || !card || card.via === 'mention' || card.directRequest) {
      continue
    }
    for (const ts of card.more ?? []) {
      const key = hqIntakeKey({ channel: card.channel, ts })
      decided.set(key, Math.max(decided.get(key) ?? 0, row.doneAt))
    }
  }
  for (const key of own) {
    if (key) {
      decided.delete(key)
    }
  }
  return decided
}

/** Whether a mark is known to be from before `decidedAt`. Unknown is false: a lost ask is worse than an
 *  extra card. `sightings`: absent for a 🆕, whose time they do not hold. `firstSeen`: when a pass first
 *  recorded this kind of mark, for one whose Slack push never came. */
export function hqMarkBefore(
  key: string,
  decidedAt: number,
  sightings: HqMarkSightings | undefined,
  firstSeen: () => number | null
): boolean {
  const after = sightings?.madeAfter(key) ?? null
  if (after !== null && after > decidedAt) {
    return false
  }
  if (sightings?.exact(key)) {
    return true
  }
  const seen = firstSeen()
  // Why not before `after`: that record is of an earlier 👾, taken off since.
  return seen !== null && seen <= decidedAt && (after === null || seen > after)
}
