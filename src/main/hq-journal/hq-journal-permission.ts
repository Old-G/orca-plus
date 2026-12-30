import type { HqJournalInput } from '../../shared/hq-journal'
import {
  HQ_PERMISSION_JOURNAL_SOURCE,
  HQ_PERMISSION_RESEND_KEY,
  HQ_PERMISSION_RESEND_SOURCE,
  HQ_PERMISSION_SENDING_SOURCE
} from '../../shared/pulse-permission'
import type { OutgoingSentContext } from '../../shared/outgoing-approval/outgoing-sent-context'
import type { PulseDecision, PulseDraft } from '../../shared/pulse-types'
import { draftJournal, type HqJournalPlacer } from './hq-journal-adapters'

/** Custom build (phone-permission): over the card of an answer that came back. First the note typed on
 *  the phone, as Send again repeats it and the card cuts a long text; then why the answer stopped. */
export function permissionStoppedNote(context: OutgoingSentContext | null | undefined): string {
  const why =
    'Your decision is saved, but the phone it was sent from is unpaired or may no longer answer'
  const reason = {
    phone: `${why}, so the chat did not get it.`,
    'phone-unsure': `${why}. The chat may already have the decision: look there before you send it again.`
  }
  const stopped = context?.permissionStopped
  return [
    context?.permissionNote ? `Note from the phone:\n${context.permissionNote}` : '',
    stopped ? reason[stopped] : ''
  ]
    .filter(Boolean)
    .map((part) => `${part}\n\n`)
    .join('')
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
    dedupeKey: `${card.dedupeKey}${HQ_PERMISSION_RESEND_KEY}${nth}`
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
