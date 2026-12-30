import type { HqIntake } from './hq-slack-intake'

/** The owner's own words stand under every message of this open card: a quiet line, not a request. */
export function hqAnsweredByHand(_card: HqIntake): boolean {
  return false
}
