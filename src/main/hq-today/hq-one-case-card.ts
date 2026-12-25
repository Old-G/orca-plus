// Custom build (hq-one-case): what lines joined by meaning do to the card they joined.
import { hqDmParts, hqJoinDm } from '../../shared/hq-dm-burst-parts'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

/** A joined card taken back to its own lines, and each line that had joined it. */
export function hqCaseApart(card: HqIntake): { head: HqIntake; joined: HqIntake[] } | null {
  const parts = hqDmParts(card)
  const own = parts.filter((part) => !part.joined)
  return own.length === parts.length || !own.length
    ? null
    : {
        head: hqJoinDm(own),
        joined: parts.filter((part) => part.joined).map((part) => hqJoinDm([part]))
      }
}

/** A line joined it since: the card is news again. */
export function hqCaseGrew(before: HqIntake, now: HqIntakeDraft): boolean {
  const had = new Set([before.ts, ...(before.more ?? [])])
  return !!now.dmParts?.some((part) => part.joined && !had.has(part.ts))
}
