import type { HqJournalInput } from '../../shared/hq-journal'
import {
  HQ_PERMISSION_JOURNAL_SOURCE,
  HQ_PERMISSION_RESEND_SOURCE,
  HQ_PERMISSION_SENDING_SOURCE
} from '../../shared/pulse-permission'
import type { PulseDecision, PulseDraft } from '../../shared/pulse-types'
import { draftJournal, type HqJournalPlacer } from './hq-journal-adapters'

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
  return [
    card,
    {
      ...card,
      ...(delivery === 'failed'
        ? { source: HQ_PERMISSION_RESEND_SOURCE, status: 'open' as const }
        : sending),
      dedupeKey: `${card.dedupeKey}:resend:${failures}`
    }
  ]
}
