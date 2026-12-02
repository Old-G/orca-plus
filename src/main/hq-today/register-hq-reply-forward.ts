// Custom build (hq-feed-mechanical, owner 02.12): the live wiring of the mechanical feed's answer
// forwarding — the chat that asked, its lead, or the closed chat brought back — shared by the Slack,
// ClickUp and MR answer readers so each records an answer the same way.
import { getHqSessions } from '../hq-sessions/hq-sessions'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  deliverToNativeChat,
  deliverWaitingReply
} from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { runHqReopenChatOnDesktop } from './hq-request-on-desktop'
import { passHqWaitingReply } from './hq-waiting-reply-pass'
import { forwardingRecordReply, type HqReplyForwardDeps } from './hq-reply-forward'
import { hqFeedMechanical } from '../../shared/hq-feed-mode'
import type { PulseWaiting, PulseWaitingReply } from '../../shared/pulse-types'

const WAKE_TRIES = 15
const WAKE_STEP_MS = 1_000
const SENDER = 'hq-reply-forward'

/**
 * Custom build (pulse-wake, C2): reopens a chat closed to wait and gives it the prompt; failing that, a
 * new chat from its handoff takes the prompt as its work. True once one of them took it.
 */
export function hqWakeChat(
  runtime: OrcaRuntimeService,
  sender: string
): (waiting: PulseWaiting, prompt: string) => Promise<boolean> {
  return async (waiting, prompt) => {
    if (!waiting.agentSessionId) {
      return false
    }
    const live = runtime.pulseLiveSessionOf(waiting.agentSessionId)
    const worktreeId = runtime.pulseGetSession(live)?.worktreeId ?? waiting.worktreeId ?? null
    if (worktreeId && runHqReopenChatOnDesktop(live, worktreeId).ok) {
      for (let tries = 0; tries < WAKE_TRIES; tries += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, WAKE_STEP_MS))
        if (await deliverToNativeChat(live, prompt, sender)) {
          return true
        }
      }
    }
    return (await getHqSessions()?.wakeFrom({ sessionId: live, work: prompt })) != null
  }
}

export function hqReplyForwardDeps(store: Store, runtime: OrcaRuntimeService): HqReplyForwardDeps {
  const passDeps = {
    listOpen: () => runtime.pulseListWaitings({ status: 'open' }),
    deliver: deliverWaitingReply,
    liveChat: (sessionId: string) => runtime.pulseLiveSessionOf(sessionId),
    coldHandoff: async (request: { sessionId: string; work: string; from: null }) =>
      (await getHqSessions()?.coldHandoff(request)) ?? null,
    markDelivered: (id: string, replyTs: string | undefined) =>
      void runtime.pulseMarkWaitingReplyDelivered(id, replyTs)
  }
  return {
    mechanical: () => hqFeedMechanical(store.getSettings()),
    pass: (waitingId, replyTs, prompt) => passHqWaitingReply(passDeps, waitingId, replyTs, prompt),
    liveChat: (sessionId) => runtime.pulseLiveSessionOf(sessionId),
    // Why the router's lookup: an `orca hq reassign` move wins over the Lead that launched the chat.
    leadOf: (sessionId) => {
      const lead = runtime.pulseRouter().leadOf(sessionId)
      const state = lead ? runtime.pulseGetSession(lead)?.state : undefined
      return lead && state && state !== 'closed' ? lead : null
    },
    deliver: (sessionId, prompt) => deliverToNativeChat(sessionId, prompt, SENDER),
    wake: hqWakeChat(runtime, SENDER),
    markDelivered: passDeps.markDelivered,
    chatName: (sessionId) => runtime.pulseGetSession(sessionId)?.address ?? sessionId.slice(0, 8),
    journal: (rows) => void runtime.pulseRecordJournal(rows),
    now: Date.now,
    log: (message) => console.log('[hq-reply-forward]', message)
  }
}

/** The runtime's `recordReply`, passing each new answer on at once in the mechanical feed. */
export function hqForwardingRecordReply(
  store: Store,
  runtime: OrcaRuntimeService
): (id: string, reply: PulseWaitingReply) => PulseWaiting | null {
  return forwardingRecordReply(
    (id, reply) => runtime.pulseRecordWaitingReply(id, reply),
    hqReplyForwardDeps(store, runtime)
  )
}
