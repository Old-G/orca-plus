import { hqAnswerMayForward, hqRouterMayForward } from './hq-router-mode'
import { incomingManual, holdWaiting } from './hq-incoming-hold'
// Custom build (hq-feed-mechanical, owner 02.12): the live wiring of the mechanical feed's answer
// forwarding — the chat that asked, its lead, or the closed chat brought back — shared by the Slack,
// ClickUp and MR answer readers so each records an answer the same way.
import { hqSessionClosed } from '../../shared/hq-sessions'
import { getHqSessions } from '../hq-sessions/hq-sessions'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  deliverWaitingReply,
  waitingReplyDelivery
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
import type { PulseWaiting, PulseWaitingReply } from '../../shared/pulse-types'
import { hqMarkAnswerDelivered } from './hq-ai-marks-deps'

/** Everything here goes by itself, so the router mode holds it as the review does. */
const held = (waiting: PulseWaiting): boolean =>
  holdWaiting(waiting) || !hqAnswerMayForward(waiting)

const WAKE_TRIES = 15
const WAKE_STEP_MS = 1_000
function canRecover(runtime: OrcaRuntimeService, waiting: PulseWaiting, live: string): boolean {
  if (held(waiting)) {
    return false
  }
  const target = runtime.pulseRouter().answerTarget(waiting.id, waiting.replyTs ?? '')
  return target?.sessionId === live
}

async function recoverAnswer(
  runtime: OrcaRuntimeService,
  waiting: PulseWaiting,
  prompt: string,
  recipient: string,
  leadOf?: (sessionId: string) => string | null
): Promise<boolean | null> {
  const current = () =>
    runtime.pulseListWaitings({ status: 'open' }).find((entry) => entry.id === waiting.id)
  const answer = current()
  const target = () => runtime.pulseRouter().answerTarget(waiting.id, waiting.replyTs ?? '')
  const initial = target()
  const live = waiting.agentSessionId
  if (!answer || !initial || !live) {
    return null
  }
  const result = await deliverWaitingReply({ ...answer, agentSessionId: recipient }, prompt, () => {
    const address = target()
    const latest = current()
    return (
      !held(waiting) &&
      address?.sessionId === live &&
      address.room === initial.room &&
      address.assignment === initial.assignment &&
      address.memory === initial.memory &&
      (!leadOf || (!address.sameSessionOnly && leadOf(live) === recipient)) &&
      !!latest &&
      latest.replyTs === waiting.replyTs &&
      latest.reply === waiting.reply &&
      latest.repliedAt === answer.repliedAt
    )
  })
  if (typeof result === 'object' && result !== null) {
    return result.sessionId === recipient ? true : null
  }
  return result
}

/** Custom build (T14): reopens the closed chat itself and gives it the prompt; true once it took it. */
function hqReopenChat(
  runtime: OrcaRuntimeService
): (waiting: PulseWaiting, prompt: string) => Promise<boolean | null> {
  return async (waiting, prompt) => {
    if (held(waiting) || !waiting.agentSessionId) {
      return false
    }
    const live = waiting.agentSessionId
    const session = runtime.pulseGetSession(live)
    if (!session || (!waiting.wake && hqSessionClosed(session))) {
      return false
    }
    const worktreeId = session.worktreeId
    if (worktreeId && runHqReopenChatOnDesktop(live, worktreeId).ok) {
      for (let tries = 0; tries < WAKE_TRIES; tries += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, WAKE_STEP_MS))
        if (!canRecover(runtime, waiting, live)) {
          return false
        }
        const accepted = await recoverAnswer(runtime, waiting, prompt, live)
        if (accepted !== false) {
          return accepted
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
    if (held(waiting) || !waiting.agentSessionId) {
      return null
    }
    const live = waiting.agentSessionId
    const target = runtime.pulseRouter().answerTarget(waiting.id, waiting.replyTs ?? '')
    if (!waiting.wake || target?.sessionId !== live || target.sameSessionOnly) {
      return null
    }
    return (
      (await getHqSessions()?.wakeFrom({
        sessionId: live,
        work: prompt,
        deliver: async (next, body) => {
          const session = runtime.pulseGetSession(next)
          if (session?.parentSessionId !== live || session.workspace !== target.room) {
            return false
          }
          return (
            (await recoverAnswer(runtime, { ...waiting, agentSessionId: next }, body, next)) ===
            true
          )
        }
      })) ?? null
    )
  }
}

function hqClosedAskerDeps(runtime: OrcaRuntimeService): HqClosedAskerDeps {
  const leadOf = (sessionId: string) => {
    const lead = runtime.pulseRouter().leadOf(sessionId)
    const session = lead ? runtime.pulseGetSession(lead) : null
    const asker = runtime.pulseGetSession(sessionId)
    return lead &&
      asker &&
      session &&
      session.workspace === asker.workspace &&
      !hqSessionClosed(session)
      ? lead
      : null
  }
  return {
    canRecover: (waiting, live) => {
      const session = runtime.pulseGetSession(live)
      return (
        !!session &&
        (!!waiting.wake || !hqSessionClosed(session)) &&
        canRecover(runtime, waiting, live)
      )
    },
    // Why the router's lookup: an `orca hq reassign` move wins over the Lead that launched the chat.
    leadOf: (sessionId, waiting) => {
      const target = runtime.pulseRouter().answerTarget(waiting.id, waiting.replyTs ?? '')
      return target?.sessionId === sessionId && !target.sameSessionOnly ? leadOf(sessionId) : null
    },
    deliver: (sessionId, prompt, waiting) =>
      recoverAnswer(runtime, waiting, prompt, sessionId, leadOf),
    reopen: hqReopenChat(runtime),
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
  runtime: OrcaRuntimeService
): (waiting: PulseWaiting, prompt: string) => Promise<HqClosedAskerDelivery | null> {
  const deps = hqClosedAskerDeps(runtime)
  // Why the waiting's own chat as `live`: the router hands in the live end it resolved already.
  return async (waiting, prompt) =>
    waiting.agentSessionId
      ? deliverToClosedAsker(deps, waiting, waiting.agentSessionId, prompt)
      : null
}

/** `waitingReplyDelivery` for a pass nobody pressed: the mode is read again right before the turn goes. */
export const hqAutomaticReplyDelivery: typeof waitingReplyDelivery = {
  ...waitingReplyDelivery,
  deliver: (waiting, prompt, valid) =>
    waitingReplyDelivery.deliver(waiting, prompt, () => !held(waiting) && valid())
}

export function hqReplyForwardDeps(store: Store, runtime: OrcaRuntimeService): HqReplyForwardDeps {
  const passDeps = {
    listOpen: () => runtime.pulseListWaitings({ status: 'open' }),
    ...hqAutomaticReplyDelivery,
    answerTarget: (id: string, ts: string) => runtime.pulseRouter().answerTarget(id, ts),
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
    mechanical: () =>
      !incomingManual() && hqRouterMayForward() && hqFeedMechanical(store.getSettings()),
    pass: (waitingId, replyTs, prompt) => passHqWaitingReply(passDeps, waitingId, replyTs, prompt),
    liveChat: (sessionId) => runtime.pulseRouter().liveChat(sessionId),
    ...hqClosedAskerDeps(runtime),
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
    (id, reply) =>
      runtime.pulseRecordWaitingReply(
        id,
        incomingManual() ? { ...reply, keepUnread: true } : reply
      ),
    hqReplyForwardDeps(store, runtime)
  )
}
