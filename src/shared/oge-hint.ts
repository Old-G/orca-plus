// Custom build (oge-hint): which chat OGE, running beside Orca+, wrote down for an incoming message when it
// came. Shown on the card as one line, never acted on.
import type { PulseInboxItem } from './pulse-types'
import { HQ_INTAKE_KIND } from './hq-slack-intake'
import { HQ_WAITING_REPLY_KIND } from './hq-waiting-reply-bell'

export type { OgeHint, OgeHints } from './oge-answer'

/** The card's id when OGE may have an answer for it: an open one with a person's message. */
export function ogeHintKey(
  item: Pick<PulseInboxItem, 'id' | 'kind' | 'doneAt'> | null | undefined
): string | null {
  return item?.doneAt === null &&
    (item.kind === HQ_INTAKE_KIND || item.kind === HQ_WAITING_REPLY_KIND)
    ? item.id
    : null
}
