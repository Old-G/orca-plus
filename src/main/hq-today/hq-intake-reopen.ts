// Custom build (hq-router mode): in Manual the owner's 👾 on a message whose card is closed brings that
// very card back — the same row, so one message stays one card.
import { hqIntakeBellItem, HQ_INTAKE_KIND, readHqIntake } from '../../shared/hq-slack-intake'
import type { HqIntakeTaken } from '../../shared/hq-router-send-first'
import type { PulseInboxItem } from '../../shared/pulse-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** `taken`: the chat that has the message. A function: it reads a day of finished turns, so only for a card
 *  that does come back (24.12: asked for each decided card, it held the app 7 s a pass). */
export type HqIntakeReopen = { key: string; after: number; taken: () => HqIntakeTaken | null }

/** The closed cards whose 👾 was made after they closed, in one read of the rows. */
export function reopenHqIntakes(
  runtime: Pick<OrcaRuntimeService, 'pulseListInbox' | 'pulseReopenInboxCard'>,
  since: number,
  marks: readonly HqIntakeReopen[]
): void {
  if (marks.length === 0) {
    return
  }
  const rows = Map.groupBy(
    runtime.pulseListInbox(true, { kind: HQ_INTAKE_KIND, since }),
    (item) => item.dedupeKey
  )
  for (const mark of marks) {
    reopenHqIntake(runtime, rows.get(mark.key) ?? [], mark)
  }
}

function reopenHqIntake(
  runtime: Pick<OrcaRuntimeService, 'pulseReopenInboxCard'>,
  rows: readonly PulseInboxItem[],
  { after, taken: takenBy }: HqIntakeReopen
): void {
  const [last] = rows.toSorted((a, b) => (b.doneAt ?? Infinity) - (a.doneAt ?? Infinity))
  const card = readHqIntake(last?.refId ?? null)
  // Why strictly after: the 👾 that raised the card is still on the message once he has closed it.
  if (!last || !card || last.doneAt === null || last.doneAt >= after) {
    return
  }
  const taken = takenBy()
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
}
