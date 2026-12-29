import type { HqJournalInput } from '../../shared/hq-journal'
import {
  HQ_PERMISSION_JOURNAL_SOURCE,
  HQ_PERMISSION_RESEND_SOURCE,
  HQ_PERMISSION_SENDING_SOURCE
} from '../../shared/pulse-permission'
import type { OutgoingSentContext } from '../../shared/outgoing-approval/outgoing-sent-context'
import type { PulseDecision, PulseDraft } from '../../shared/pulse-types'
import { draftJournal, type HqJournalPlacer } from './hq-journal-adapters'

/** Custom build (phone-permission): why a saved answer came back, in the card's own words. */
export function permissionStoppedNote(context: OutgoingSentContext | null | undefined): string {
  const why =
    'Your decision is saved, but the phone you gave it from is unpaired or may no longer answer'
  switch (context?.permissionStopped) {
    case 'phone':
      return `${why}, so the chat did not get it.\n\n`
    case 'phone-unsure':
      return `${why}. The chat may already have the decision: look there before you send it again.\n\n`
    default:
      return ''
  }
}

/** Custom build (agent-permission): a draft's card and, once the asking chat did not take the owner's
 *  answer, one more that asks to send it again — a settled journal row never reopens. */
export function permissionJournal(
  draft: PulseDraft,
  place: HqJournalPlacer,
  decision: PulseDecision | null
): HqJournalInput[] {
  const card = draftJournal(draft, place, decision)
  const { permissionDelivery: delivery, permissionFailures: failures = 0 } =
    decision?.sentContext ?? {}
  if (!delivery || card.source !== HQ_PERMISSION_JOURNAL_SOURCE) {
    return [card]
  }
  const sending = delivery === 'pending' ? { source: HQ_PERMISSION_SENDING_SOURCE } : {}
  if (failures === 0) {
    return [{ ...card, ...sending }]
  }
  const resend = (nth: number): HqJournalInput => ({
    ...card,
    dedupeKey: `${card.dedupeKey}:resend:${nth}`
  })
  return [
    card,
    // Why every earlier one: two quick failures fit between journal passes, and the first still asks.
    ...Array.from({ length: failures - 1 }, (_, index) => resend(index + 1)),
    {
      ...resend(failures),
      ...(delivery === 'failed'
        ? {
            source: HQ_PERMISSION_RESEND_SOURCE,
            status: 'open' as const,
            body: `${permissionStoppedNote(decision?.sentContext)}${card.body ?? ''}`
          }
        : sending)
    }
  ]
}
