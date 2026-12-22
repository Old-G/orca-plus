// Custom build (hq-router send first, router v2 T5): the middle zone wired to Orca+ — sends go to the
// chat's native session, «не моё» is read from the chats' finished turns, outcomes go to router_log.
// Router not-mine loop (02.12): sends and refusals go to router_sends; a chat is sent a message only while
// it is open, not handed off, and not a Lead whose plan names another Lead now.
import { hqRouterAdmission, requireCurrentRoute } from './hq-router-guard'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { readHqFinishedChat } from '../../shared/hq-chat-history'
import { hqRouterMessageRef, hqRouterSendFirstPrompt } from '../../shared/hq-router-send-first'
import { hqIntakePrompt } from '../../shared/hq-slack-intake'
import { PULSE_BELL_KIND } from '../../shared/pulse-bell'
import { hqPlanLeadPassedOn, hqReadPlanLeadRefs } from '../hq-journal/hq-lead-plan-line'
import { intakeTurn } from './hq-intake-turn'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqRouterLogKey } from './hq-intake-close-route'
import type { HqRouterSendFirstDeps } from './hq-router-send-first'
import { HQ_ROUTER_IDLE_GRACE_MS } from './hq-router-card-state'

/** Router not-mine loop (02.12): whether the router may still send this chat a message by itself. */
export async function hqRouterChatTakesSends(
  runtime: Pick<OrcaRuntimeService, 'pulseGetSession' | 'pulseLiveSessionOf'>,
  hqPath: string | null,
  chat: string
): Promise<boolean> {
  const session = runtime.pulseGetSession(chat)
  if (!session || hqSessionClosed(session)) {
    return false
  }
  // Why: a chat that handed off sends its messages on; its successor is the one to offer.
  if (runtime.pulseLiveSessionOf(chat) !== chat) {
    return false
  }
  // Why: plans not read say nothing about a Lead change; the chat's own state above decides.
  const refs = hqPath ? await hqReadPlanLeadRefs(hqPath).catch(() => null) : null
  return !refs || !hqPlanLeadPassedOn(refs, { sessionId: chat, address: session.address })
}

export /** Router v2 T5: the middle zone's sends and the chats' «не моё», read from their finished turns. */
function hqRouterSendFirstDeps(
  runtime: OrcaRuntimeService,
  hqPath: () => string | null = () => null
): HqRouterSendFirstDeps {
  return {
    deliver: async (chat, card, current) => {
      const admission = await hqRouterAdmission(runtime, hqPath, card, 'send', chat)
      if (!admission || (current && !current())) {
        return false
      }
      const result = await intakeTurn(runtime, {
        card,
        settleReceipt: true,
        target: chat,
        scope: admission.scope,
        prompt: hqRouterSendFirstPrompt(
          hqIntakePrompt(card, { projectName: card.route?.project ?? card.project, note: '' }),
          hqRouterMessageRef(hqRouterLogKey(card))
        ),
        validate: () => requireCurrentRoute(admission, current)
      })
      return result.state === 'accepted'
    },
    finishedTurns: (since) =>
      runtime
        .pulseListInbox(true, { kind: PULSE_BELL_KIND.agentFinished, since })
        .flatMap((item) => {
          const turn = readHqFinishedChat(item)
          return turn?.sessionId
            ? [
                {
                  chat: turn.sessionId,
                  at: turn.finishedAt,
                  text: turn.fullMessage ?? turn.lastMessage
                }
              ]
            : []
        }),
    rewriteOutcome: (key, input) => runtime.pulseRouter().rewriteAutoOutcome(key, input),
    reopenOutcome: (key, reason) => runtime.pulseRouter().reopenAutoOutcome(key, reason),
    markAuto: (key) => runtime.pulseRouter().unmarkAutoRoute(key, true),
    logOpen: (key) => runtime.pulseRouter().routeStillOpen(key),
    unmarkAuto: (key) => runtime.pulseRouter().unmarkAutoRoute(key),
    sentBefore: (key) => runtime.pulseRouter().autoSentTo(key),
    ownerClosed: (key) => runtime.pulseRouter().ownerClosedAuto(key),
    sends: (key) => runtime.pulseRouter().sends(key),
    recordSend: (key, chat, at) => runtime.pulseRouter().recordSend(key, chat, at),
    recordRefusal: (key, chat, at, reason) =>
      runtime.pulseRouter().recordRefusal(key, chat, at, reason),
    lastSendTo: (chat, at) => runtime.pulseRouter().lastSendTo(chat, at),
    candidate: (chat) => hqRouterChatTakesSends(runtime, hqPath(), chat),
    // Why (Codex 03.12): a queued turn may start before the state says so; fresh activity is busy too.
    busy: (chat) => {
      const session = runtime.pulseGetSession(chat)
      return (
        !!session &&
        (session.state === 'working' ||
          session.state === 'queued' ||
          Date.now() - session.lastActivityAt < HQ_ROUTER_IDLE_GRACE_MS)
      )
    },
    now: Date.now
  }
}
