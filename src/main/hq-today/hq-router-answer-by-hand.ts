// Custom build (hq-router mode): a person's answer the owner passes himself — said in Manual, or while the
// mode could not be read. It keeps its REPLY card; only what goes by itself asks here, never his press.
import { slackTsAt } from '../../shared/hq-plus-stamp'
import { isHqReactionReply } from '../../shared/hq-waiting-replies'
import type { PulseWaiting, PulseWaitingReply } from '../../shared/pulse-types'
import type { HqAnswerPass } from './hq-intake-answers'
import { hqRouterMayForward } from './hq-router-mode'
import {
  hqMarkedAnswerOutcome,
  passHqWaitingReply,
  type HqWaitingReplyPassDeps
} from './hq-waiting-reply-pass'

type Said = Pick<PulseWaiting, 'reply' | 'replyTs' | 'replyParts' | 'repliedAt'>

/** When the answer was said, by its first message. */
function saidAt(answer: Said): number {
  // Why not a reaction's ts: it is the question's own, and a reaction has no time of its own.
  const parts = isHqReactionReply(answer) ? [] : [answer.replyTs, ...(answer.replyParts ?? [])]
  const times = parts.map(slackTsAt).filter((at) => at !== null)
  return times.length > 0 ? Math.min(...times) : (answer.repliedAt ?? Date.now())
}

export function hqAnswerByHand(answer: Said): boolean {
  return !hqRouterMayForward(saidAt(answer))
}

function unread(waiting: PulseWaiting): boolean {
  return waiting.status === 'open' && !!waiting.repliedAt && waiting.replyDeliveredAt === null
}

/** The delivery of whatever passes answers by itself: the mode is asked again right before the send. */
export function hqAutoAnswerDelivery(
  deliver: HqWaitingReplyPassDeps['deliver']
): HqWaitingReplyPassDeps['deliver'] {
  return (waiting, prompt, valid) =>
    deliver(waiting, prompt, () => !hqAnswerByHand(waiting) && valid())
}

/** Whether a new answer waits behind the unread one instead of taking its place: the unread one went to no
 *  chat, so its words would be lost. One that carries every message of it replaces it, as before. */
export function hqKeepsUnreadAnswer(
  waiting: PulseWaiting | undefined,
  reply: PulseWaitingReply
): boolean {
  if (!waiting?.replyTs || !unread(waiting)) {
    return false
  }
  const next = reply.parts ?? [reply.ts]
  const carried = (waiting.replyParts ?? [waiting.replyTs]).every((ts) => next.includes(ts))
  return (
    !carried &&
    (hqAnswerByHand(waiting) ||
      hqAnswerByHand({
        reply: reply.text,
        replyTs: reply.ts,
        replyParts: reply.parts ? [...reply.parts] : null,
        repliedAt: Date.now()
      }))
  )
}

/** A 👾 on an answer passes it like Pass on its card; one the owner passes himself stays there. */
export async function passHqMarkedAnswer(
  deps: HqWaitingReplyPassDeps,
  waiting: PulseWaiting | null,
  waitingId: string,
  replyTs: string,
  markedAfter: number | null
): Promise<HqAnswerPass> {
  // Why a chat is needed: an answer to a question no chat asked has no Pass on its card, so it is routed.
  const byHand = (): boolean =>
    !!waiting?.agentSessionId &&
    waiting.replyTs === replyTs &&
    unread(waiting) &&
    hqAnswerByHand(waiting)
  if (byHand()) {
    return 'by-hand'
  }
  const pass = await passHqWaitingReply(
    { ...deps, deliver: hqAutoAnswerDelivery(deps.deliver) },
    waitingId,
    replyTs
  )
  return !pass.ok && pass.reason !== 'gone' && byHand()
    ? 'by-hand'
    : hqMarkedAnswerOutcome(pass, waiting, replyTs, markedAfter)
}
