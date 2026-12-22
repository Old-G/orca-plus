import { hqSameExternalMessage } from '../../shared/hq-intake-external'
import {
  HQ_INTAKE_KIND,
  hqIntakeKey,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqRouterLogKey } from './hq-intake-close-route'
import { hqIntakeMessages } from './hq-router-taken'

/** Nobody else has it: not the owner, not a chat, not an earlier send. */
export function hqRouterUntouched(
  runtime: OrcaRuntimeService,
  card: HqIntake,
  floor: number
): boolean {
  const router = runtime.pulseRouter()
  const keys = new Set([hqIntakeKey(card)])
  for (const message of hqIntakeMessages(card)) {
    const key = hqRouterLogKey(message)
    if (
      router.ownerChoice(key) ||
      router.ownerClosedAuto(key) ||
      router.sends(key).some((send) => send.refusedAt === null)
    ) {
      return false
    }
    keys.add(hqIntakeKey(message))
  }
  if (
    card.channel === 'clickup' &&
    card.permalink &&
    runtime
      .pulseListWaitingReplyClaims(floor)
      .some((claim) => hqSameExternalMessage(card.permalink!, claim.link))
  ) {
    return false
  }
  return !runtime.pulseListInbox(true, { kind: HQ_INTAKE_KIND, since: floor }).some((item) => {
    if (!item.dedupeKey || !keys.has(item.dedupeKey)) {
      return false
    }
    const live = readHqIntake(item.refId)
    return (
      item.doneAt !== null ||
      !live ||
      !!(
        live.sent ||
        live.taken ||
        live.waitingReview ||
        live.notMine?.length ||
        live.deliveryPending
      ) ||
      (card.channel === 'clickup' &&
        (card.sourceAccount !== live.sourceAccount ||
          card.sourceScope !== live.sourceScope ||
          live.text !== card.text ||
          live.permalink !== card.permalink))
    )
  })
}
