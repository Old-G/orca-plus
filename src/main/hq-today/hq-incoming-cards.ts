import {
  hqIntakeBellItem,
  hqIntakeKey,
  HQ_INTAKE_KIND,
  readHqIntake
} from '../../shared/hq-slack-intake'
import { hqSameExternalMessage } from '../../shared/hq-intake-external'
import { isIncomingReview } from '../../shared/hq-incoming-review'
import type { HqLedgerSignal } from '../../shared/hq-ledger'
import { hqExternalIntake } from './hq-external-card'
import { holdIntake, intakeKeys } from './hq-incoming-hold'
import { originKey, withIncomingOrigin, type IncomingOrigin } from './hq-incoming-origin'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type Reader = Pick<
  OrcaRuntimeService,
  | 'pulseIntake'
  | 'pulseListInbox'
  | 'pulseListWaitingReplyClaims'
  | 'pulseAddInboxItem'
  | 'pulseSetInboxCard'
>

export function reviewExternalSignal(
  runtime: Reader,
  signal: HqLedgerSignal,
  origin: IncomingOrigin,
  now: number
): boolean {
  if (signal.fromOwner || !signal.forOwner || !signal.link) {
    return false
  }
  const card = hqExternalIntake({
    link: signal.link,
    author: signal.author ?? 'Unknown',
    authorId: signal.authorId,
    text: signal.text,
    label: signal.title,
    at: signal.at,
    sourceAccount: origin.sourceAccount
  })
  if (!card || !holdIntake(card)) {
    return false
  }
  const reviews = runtime.pulseIntake().reviews
  const keys = intakeKeys(card)
  if (reviews.prior(keys)) {
    return true
  }
  const key = hqIntakeKey(card)
  const existing = runtime
    .pulseListInbox(false, { kind: HQ_INTAKE_KIND })
    .find((row) => row.dedupeKey === key)
  if (existing) {
    const prior = readHqIntake(existing.refId)
    if (!prior || !isIncomingReview(existing) || prior.sourceAccount !== origin.sourceAccount) {
      return true
    }
    const gitLab = card.channel === 'gitlab'
    if (gitLab && !origin.sourceAccount) {
      return true
    }
    if (gitLab || prior.text !== card.text || prior.author !== card.author) {
      const { authorId, ...said } = card
      const update = hqIntakeBellItem({
        ...said,
        // Why: a card from before the id was kept stays as it was saved.
        ...(prior.authorId && authorId ? { authorId } : {}),
        ...(prior.byHand ? { byHand: true as const } : {})
      })
      const change = {
        title: update.title,
        body: update.body ?? null,
        refId: update.refId ?? null
      }
      runtime.pulseSetInboxCard(existing.id, gitLab ? withIncomingOrigin(change, origin) : change)
    }
    return true
  }
  if (
    runtime
      .pulseListInbox(true, { kind: HQ_INTAKE_KIND, since: now - 2 * 86_400_000 })
      .some((i) => i.dedupeKey === key && i.doneAt !== null && i.doneAction !== 'gone')
  ) {
    return true
  }
  if (
    card.channel === 'clickup' &&
    runtime
      .pulseListWaitingReplyClaims(now - 2 * 86_400_000)
      .some((c) => hqSameExternalMessage(signal.link!, c.link))
  ) {
    return true
  }
  reviews.capture(originKey(card.channel, card.ts), origin)
  runtime.pulseAddInboxItem({ ...hqIntakeBellItem(card), kind: HQ_INTAKE_KIND })
  return true
}
