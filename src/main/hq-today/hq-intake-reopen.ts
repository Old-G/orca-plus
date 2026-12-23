// Custom build (hq-router mode): in Manual the owner's 👾 on a message whose card is closed brings that
// very card back — the same row, so one message stays one card.
import { hqIntakeBellItem, HQ_INTAKE_KIND, readHqIntake } from '../../shared/hq-slack-intake'
import type { HqIntakeTaken } from '../../shared/hq-router-send-first'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export function reopenHqIntake(
  runtime: Pick<OrcaRuntimeService, 'pulseListInbox' | 'pulseReopenInboxCard'>,
  since: number,
  dedupeKey: string,
  after: number,
  taken: HqIntakeTaken | null
): boolean {
  const rows = runtime
    .pulseListInbox(true, { kind: HQ_INTAKE_KIND, since })
    .filter((item) => item.dedupeKey === dedupeKey)
  const [last] = rows.toSorted((a, b) => (b.doneAt ?? Infinity) - (a.doneAt ?? Infinity))
  const card = readHqIntake(last?.refId ?? null)
  // Why strictly after: the 👾 that raised the card is still on the message once he has closed it.
  if (!last || !card || last.doneAt === null || last.doneAt >= after) {
    return false
  }
  const {
    sent: _sent,
    taken: _taken,
    aiVia: _aiVia,
    forwardedBy: _by,
    deliveryPending: _pending,
    ...rest
  } = card
  const item = hqIntakeBellItem({ ...rest, byHand: true, ...(taken ? { taken } : {}) })
  runtime.pulseReopenInboxCard(last.id, {
    title: item.title,
    body: item.body ?? null,
    refId: item.refId ?? null
  })
  return true
}
