import { hqHasJoined } from './hq-dm-burst-parts'
import { readHqIntake, type HqIntake } from './hq-slack-intake'
import type { PulseInboxItem } from './pulse-types'

/** What a card says: the badge, the Manual stamp and the no-chat suggestion change under the same message. */
export function hqIntakeContent(card: HqIntake): string {
  return JSON.stringify({
    ...card,
    deliveryPending: undefined,
    byHand: undefined,
    noChat: undefined
  })
}

/** Whether an open row still holds the card the owner pressed. */
export function sameHqIntakeContent(live: string | null, chosen: string | null): boolean {
  if (live === chosen) {
    return true
  }
  const now = readHqIntake(live)
  const then = readHqIntake(chosen)
  return !!now && !!then && hqIntakeContent(now) === hqIntakeContent(then)
}

/** Whether the item is shown in full: a pile, or a card whose last line may be a request of its own. */
export function hqIntakeShownWhole(item: Pick<PulseInboxItem, 'refId' | 'engine'>): boolean {
  if ((item.engine?.members.length ?? 0) > 1) {
    return true
  }
  const card = readHqIntake(item.refId)
  return !!card && hqHasJoined(card)
}
