// Custom build (hq-reply-approve, Codex 04.12): one in-flight delivery per answer — Pass, Reopen, New chat
// and the pickers' Send all reserve the same key, so two chats never take one answer.
import type { HqWaitingReplyRef } from '../../../../../shared/hq-waiting-reply-bell'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { sendHqRoutePromptTo, type HqRouteTarget } from './hq-route-send'

type ReplyKeyRef = Pick<HqWaitingReplyRef, 'waitingId' | 'replyTs'>

const delivering = new Set<string>()

function replyKey(ref: ReplyKeyRef): string {
  return `${ref.waitingId}\u0000${ref.replyTs}`
}

/** Runs `work` holding the answer; `busy` comes back at once while another delivery holds it. */
export async function withHqWaitingReplyReserved<T>(
  ref: ReplyKeyRef,
  busy: T,
  work: () => Promise<T>
): Promise<T> {
  const key = replyKey(ref)
  if (delivering.has(key)) {
    return busy
  }
  delivering.add(key)
  try {
    return await work()
  } finally {
    delivering.delete(key)
  }
}

/** The owner's Send of an answer to a chat he picked; true once that chat took it. */
export async function sendHqWaitingReplyTo(
  ref: ReplyKeyRef,
  target: HqRouteTarget,
  prompt: string
): Promise<boolean> {
  const sent = await withHqWaitingReplyReserved(ref, null, async () => {
    const result = await sendHqRoutePromptTo(target, prompt)
    if (result.sent) {
      // Why: the answer reached that chat — handled, and recorded as that chat's.
      await window.api.pulseBell.skipWaitingReply(
        ref.waitingId,
        ref.replyTs,
        true,
        result.sessionId
      )
    }
    return result.sent
  })
  if (sent === null) {
    toast.error(
      translate(
        'auto.hqWaitingReply.delivering',
        'This answer is on its way to a chat — wait for it before sending it again'
      )
    )
  }
  return sent === true
}
