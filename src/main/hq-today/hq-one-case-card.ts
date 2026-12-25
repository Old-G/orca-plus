// Custom build (hq-one-case): what lines joined by meaning do to the card they joined.
import { hqDmParts, hqJoinDm } from '../../shared/hq-dm-burst-parts'
import { hqIsDirectDm } from '../../shared/hq-dm-burst'
import {
  HQ_INTAKE_TEXT_MAX,
  hqIntakeKey,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { holdIntake } from './hq-incoming-hold'
import type { HqCaseInput } from './hq-one-case-pass'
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

/** The person's cards still up, sent nowhere, not being sent; `open`: those the poll will write a new line
 *  on. A line joined to any other card would be seen nowhere. */
export function hqCaseCardsUp({
  raised,
  handled,
  absorbed,
  mentioned,
  marked,
  marksRead,
  since,
  settled
}: HqCaseInput): { up: Map<string, HqIntake>; open: Map<string, HqIntake> } {
  const now = new Set(mentioned.map((draft) => hqIntakeKey(draft)))
  const up = new Map<string, HqIntake>()
  const open = new Map<string, HqIntake>()
  for (const [key, payload] of raised) {
    const card = readHqIntake(payload)
    if (
      card &&
      hqIsDirectDm(card) &&
      card.authorSlackId &&
      !card.pasted &&
      !card.conversationId &&
      !card.aiVia &&
      !card.sent &&
      !card.taken &&
      !card.deliveryPending &&
      !card.waitingReview &&
      card.noChat?.stop !== 'rejected' &&
      !handled.has(key) &&
      !marked.has(key) &&
      // Why: read in this pass and left out — the owner answered it, so the card is about to close.
      (!absorbed.has(key) || now.has(key)) &&
      !settled(card)
    ) {
      up.set(key, card)
      // Why not a held one: its source is checked line by line, and a line of another place fails it.
      if (marksRead && card.at >= since && !holdIntake(card)) {
        open.set(key, card)
      }
    }
  }
  return { up, open }
}

export function hqCaseJoined(
  head: HqIntakeDraft,
  lines: readonly HqIntakeDraft[]
): HqIntakeDraft | null {
  const added = lines
    .toSorted((a, b) => a.at - b.at)
    .flatMap((line) => hqDmParts(line).map((part) => ({ ...part, joined: true as const })))
  const all = [...hqDmParts(head), ...added]
  if (all.reduce((size, part) => size + part.text.length + 1, -1) > HQ_INTAKE_TEXT_MAX) {
    return null
  }
  return {
    ...hqJoinDm(all),
    // Why the strictest of them: joining must not let a line go where it could not go alone.
    ...([head, ...lines].some((line) => line.noStart) ? { noStart: true as const } : {})
  }
}
