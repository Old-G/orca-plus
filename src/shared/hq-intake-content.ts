import { readHqIntake, type HqIntake } from './hq-slack-intake'

/** What a card says. The «Delivering» badge and the Manual stamp come and go while its message stays. */
export function hqIntakeContent(card: HqIntake): string {
  return JSON.stringify({ ...card, deliveryPending: undefined, byHand: undefined })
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
