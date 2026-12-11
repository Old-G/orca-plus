// Custom build (hq-feed-mechanical, owner 02.12): the live wiring of the mechanical feed's answer
// forwarding — the chat that asked, its lead, or the closed chat brought back — shared by the Slack,
// ClickUp and MR answer readers so each records an answer the same way.
import { hqSessionClosed } from '../../shared/hq-sessions'
import { getHqSessions } from '../hq-sessions/hq-sessions'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  deliverToNativeChat,
  deliverWaitingReply
} from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { runHqReopenChatOnDesktop } from './hq-request-on-desktop'
import { hqWaitingRouterSent, passHqWaitingReply } from './hq-waiting-reply-pass'
import {
  deliverToClosedAsker,
  forwardingRecordReply,
  type HqClosedAskerDelivery,
  type HqClosedAskerDeps,
  type HqReplyForwardDeps
} from './hq-reply-forward'
import { hqFeedMechanical } from '../../shared/hq-feed-mode'
import { hqProjectLiveChat } from '../../shared/hq-router-succession'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { PulseWaiting, PulseWaitingReply } from '../../shared/pulse-types'
import { hqMarkAnswerDelivered } from './hq-ai-marks-deps'

const WAKE_TRIES = 15
const WAKE_STEP_MS = 1_000
const SENDER = 'hq-reply-forward'

/** Custom build (T14): reopens the closed chat itself and gives it the prompt; true once it took it. */
function hqReopenChat(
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
    return false
  }
}

/**
 * Custom build (T14): a new chat from the closed chat's handoff takes the prompt; its id, or null.
 * T14c: not exported — only hqClosedAskerDeps hands it out, as the last step of deliverToClosedAsker.
 */
function hqReplaceChat(
  runtime: OrcaRuntimeService
): (waiting: PulseWaiting, prompt: string) => Promise<string | null> {
  return async (waiting, prompt) => {
    if (!waiting.agentSessionId) {
      return null
    }
    const live = runtime.pulseLiveSessionOf(waiting.agentSessionId)
    return (await getHqSessions()?.wakeFrom({ sessionId: live, work: prompt })) ?? null
  }
}

/** Why a day: a chat left idle longer is not «the live chat» an answer should land in unasked. */
const PROJECT_CHAT_WINDOW_MS = 24 * 60 * 60_000

/** Router v3 T3: the project's one live chat (a live lease, not handed on) for a waiting's answer. */
function hqProjectChatFor(
  runtime: OrcaRuntimeService,
  waiting: PulseWaiting,
  tried: readonly string[]
): string | null {
  const asker = waiting.agentSessionId ? runtime.pulseGetSession(waiting.agentSessionId) : null
  const place = {
    project: waiting.project ?? asker?.project ?? null,
    worktreeId: waiting.worktreeId ?? asker?.worktreeId ?? null
  }
  const records = getStructuredAgentSessionHost()?.deps.store
  const router = runtime.pulseRouter()
  const live = runtime
    .pulseListRecentSessions(Date.now() - PROJECT_CHAT_WINDOW_MS)
    .filter(
      (session) =>
        !hqSessionClosed(session) &&
        Boolean(records?.getRecord(session.sessionId)?.lease.runtimeFence) &&
        router.liveChat(session.sessionId) === session.sessionId
    )
  return hqProjectLiveChat(live, place, tried)?.sessionId ?? null
}

/**
 * T14c: the steps of the one delivery order for an answer whose asker is closed — reopen, its open Lead,
 * the project's chat, a new chat last. The only place a replacement chat for an answer is wired.
 */
function hqClosedAskerDeps(runtime: OrcaRuntimeService, sender: string): HqClosedAskerDeps {
  return {
    // Why the router's lookup: an `orca hq reassign` move wins over the Lead that launched the chat.
    leadOf: (sessionId) => {
      const lead = runtime.pulseRouter().leadOf(sessionId)
      const session = lead ? runtime.pulseGetSession(lead) : null
      return lead && session && !hqSessionClosed(session) ? lead : null
    },
    projectChat: (waiting, tried) => hqProjectChatFor(runtime, waiting, tried),
    deliver: (sessionId, prompt) => deliverToNativeChat(sessionId, prompt, sender),
    reopen: hqReopenChat(runtime, sender),
    replace: hqReplaceChat(runtime),
    chatName: (sessionId) => runtime.pulseGetSession(sessionId)?.address ?? sessionId.slice(0, 8)
  }
}

/**
 * Custom build (pulse-wake, C2; T14c): the full-feed router's `--wake` — the closed chat's answer goes by
 * the same order as the mechanical feed's (deliverToClosedAsker); where it went, or null. `waiting`
 * carries the live end of the asker's handoff chain as its chat.
 */
export function hqDeliverToClosedAsker(
  runtime: OrcaRuntimeService,
  sender: string
): (waiting: PulseWaiting, prompt: string) => Promise<HqClosedAskerDelivery | null> {
  const deps = hqClosedAskerDeps(runtime, sender)
  // Why the waiting's own chat as `live`: the router hands in the live end it resolved already.
  return async (waiting, prompt) =>
    waiting.agentSessionId
      ? deliverToClosedAsker(deps, waiting, waiting.agentSessionId, prompt)
      : null
}

export function hqReplyForwardDeps(store: Store, runtime: OrcaRuntimeService): HqReplyForwardDeps {
  const passDeps = {
    listOpen: () => runtime.pulseListWaitings({ status: 'open' }),
    deliver: deliverWaitingReply,
    // Router v3 T3: handoffs and Lead handovers (plan, reassign) followed.
    liveChat: (sessionId: string) => runtime.pulseRouter().liveChat(sessionId),
    markDelivered: (id: string, replyTs: string | undefined, skipped?: boolean, to?: string) =>
      void hqMarkAnswerDelivered(runtime, id, replyTs, skipped, to),
    // Owner 09.12: an answer the router already sent to a chat by itself is not passed again.
    routerSent: hqWaitingRouterSent((channel, ts) =>
      runtime.pulseRouter().sentMessage(channel, ts)
    ),
    log: (message: string) => console.log('[hq-reply-forward]', message)
  }
  return {
    mechanical: () => hqFeedMechanical(store.getSettings()),
    pass: (waitingId, replyTs, prompt) => passHqWaitingReply(passDeps, waitingId, replyTs, prompt),
    liveChat: (sessionId) => runtime.pulseRouter().liveChat(sessionId),
    ...hqClosedAskerDeps(runtime, SENDER),
    markDelivered: passDeps.markDelivered,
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
