// Custom build (hq-router mode): answers the owner passes himself whose question was closed meanwhile — an
// agent's `wait resolve` must not take a card he has not decided. Read from the open cards, so an old
// answer nobody shows any more is never raised.
import { HQ_WAITING_REPLY_KIND, readHqWaitingReplyRef } from '../../shared/hq-waiting-reply-bell'
import type { PulseWaiting } from '../../shared/pulse-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export type HqHeldAnswersSource = Pick<OrcaRuntimeService, 'pulseListInbox' | 'pulseListWaitings'>

export function hqHeldAnswers(runtime: HqHeldAnswersSource): PulseWaiting[] {
  const cards = runtime
    .pulseListInbox(false, { kind: HQ_WAITING_REPLY_KIND })
    .flatMap((item) => readHqWaitingReplyRef(item.refId) ?? [])
    .filter((ref) => ref.byHand)
  if (cards.length === 0) {
    return []
  }
  const open = new Set(runtime.pulseListWaitings({ status: 'open' }).map((waiting) => waiting.id))
  const shown = new Map(
    cards.flatMap((ref) => (open.has(ref.waitingId) ? [] : [[ref.waitingId, ref.replyTs] as const]))
  )
  return shown.size === 0
    ? []
    : runtime
        .pulseListWaitings({ direction: 'on-them' })
        .filter(
          (waiting) =>
            waiting.status !== 'open' &&
            waiting.replyDeliveredAt === null &&
            waiting.replyTs !== null &&
            shown.get(waiting.id) === waiting.replyTs
        )
}

/** What the owner's own press may pass: every open question, and the held answers of closed ones. */
export function hqPassableWaitings(runtime: HqHeldAnswersSource): PulseWaiting[] {
  return [...runtime.pulseListWaitings({ status: 'open' }), ...hqHeldAnswers(runtime)]
}
