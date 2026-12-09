// Custom build (owner 09.12): the 🤖 / ✅ record wired to Orca+ — pulse's slack_ai_marks, the owner's own
// Slack token (a bot is not in his DMs), the emoji name and the switch from the router's settings.
import type { PulseWaiting } from '../../shared/pulse-types'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { slackOwnerAck, slackOwnerReaction } from '../slack/slack-owner-actions'
import {
  createHqAiMarks,
  hqAiMarks,
  hqWaitingAnswerChat,
  hqWaitingAnswerMessages,
  installHqAiMarks,
  type HqAiMarks
} from './hq-ai-marks'
import { logHqRouterSlackOwner } from './hq-router-log'
import { hqRouterTakenMarkName } from './hq-router-taken'

const DONE_CHECK_MS = 60_000
// Why a day: a chat closed while Orca+ was off still gets its ✅; a ✅ Slack refused for a day is dropped.
const DONE_SINCE_MS = 24 * 60 * 60_000

export function hqAiMarksFor(store: Store, runtime: OrcaRuntimeService): HqAiMarks {
  return createHqAiMarks({
    store: () => runtime.pulseRouter(),
    takenName: () => hqRouterTakenMarkName(store.getSettings()),
    react: (channel, ts, name, on) => slackOwnerReaction(channel, ts, name, on),
    ack: async (channel, ts) => {
      const result = await slackOwnerAck(channel, ts)
      logHqRouterSlackOwner('ack', result, { channel, ts })
      return result
    },
    now: Date.now
  })
}

/** Installs the app's record and, once a minute, puts the ✅ on what the chats finished. */
export function startHqAiMarks(store: Store, runtime: OrcaRuntimeService): () => void {
  const marks = hqAiMarksFor(store, runtime)
  installHqAiMarks(marks)
  let running = false
  const tick = (): void => {
    if (running) {
      return
    }
    running = true
    void marks
      .finish(Date.now() - DONE_SINCE_MS)
      .catch((error: unknown) => console.warn('[hq-ai-marks] done check failed:', error))
      .finally(() => {
        running = false
      })
  }
  const timer = setInterval(tick, DONE_CHECK_MS)
  timer.unref?.()
  return () => {
    clearInterval(timer)
    installHqAiMarks(null)
  }
}

/** A person's answer reached a chat: the 🤖 on its Slack messages. A skipped answer reached none. */
export function hqAiTakeAnswer(delivered: PulseWaiting | null): void {
  if (!delivered || delivered.replySkipped) {
    return
  }
  const chat = hqWaitingAnswerChat(delivered)
  if (chat) {
    hqAiMarks()?.take(hqWaitingAnswerMessages(delivered), chat, 'answer')
  }
}

/** `pulseMarkWaitingReplyDelivered` with the 🤖 on what it delivered — every answer pass goes through it. */
export function hqMarkAnswerDelivered(
  runtime: Pick<OrcaRuntimeService, 'pulseMarkWaitingReplyDelivered'>,
  id: string,
  replyTs?: string,
  skipped?: boolean,
  to?: string
): PulseWaiting | null {
  const delivered = runtime.pulseMarkWaitingReplyDelivered(id, replyTs, skipped, to)
  hqAiTakeAnswer(delivered)
  return delivered
}
