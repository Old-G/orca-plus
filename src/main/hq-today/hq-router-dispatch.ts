// Custom build (router v4 T4, owner 08.12 «делай», variant а): a 👾 the router could only guess (a model's
// pick, a topic, the fallback) goes to the anchor's chat by itself when the dispatcher found direct, fresh,
// undisputed evidence (pulse-router-dispatch.ts); its «why here» is the anchor's chain. Otherwise the route
// stays as it was — the owner's card.
import { hqRouterEligible, type HqRoute, type HqRouterChat } from '../../shared/hq-router'
import type { HqDispatch } from '../orca-plus/pulse/pulse-router-dispatch'

/** The routes that are only a guess: the dispatcher may replace them. */
export const HQ_ROUTER_DISPATCH_HOWS: ReadonlySet<HqRoute['how']> = new Set([
  'model',
  'fallback',
  'none',
  'topic',
  'topics'
])

/** The anchor's route in place of a guess, or the guess as it was. The target must be a chat the router
 *  itself may offer for this text (hqRouterEligible: its plan not all DONE, a done chat only for the task
 *  the text names) and have a tab open now — `tabs` read at the send, a chat with no tab (or tabs not read)
 *  waits for «Send». */
export function hqRouterDispatchRoute(
  routed: HqRoute,
  call: HqDispatch | null,
  chats: readonly HqRouterChat[],
  /** The message and its thread, as the router read them. */
  text: string,
  tabs: ReadonlySet<string> | null
): HqRoute {
  if (!call?.auto || !HQ_ROUTER_DISPATCH_HOWS.has(routed.how)) {
    return routed
  }
  const chat = hqRouterAnchorTarget(call.target, chats, text, tabs)
  if (!chat) {
    return routed
  }
  const others = [
    ...(routed.target !== 'new' && routed.target !== chat.sessionId
      ? [
          {
            sessionId: routed.target,
            title: routed.targetTitle ?? routed.target,
            repoId: routed.repoId,
            worktreeId: routed.worktreeId ?? null
          }
        ]
      : []),
    ...routed.alternatives
  ].filter((other) => other.sessionId !== chat.sessionId)
  return {
    target: chat.sessionId,
    targetTitle: chat.title,
    repoId: chat.repoId,
    worktreeId: chat.worktreeId ?? null,
    project: chat.project,
    level: chat.role === 'lead' || chat.role === 'sublead' ? 'lead' : 'worker',
    how: 'anchor',
    why: call.why,
    auto: true,
    autoClass: null,
    alternatives: others.slice(0, 2),
    confidence: null,
    model: null
  }
}

/** The anchor's target when it may still take a send by itself: a tab open now, a chat the router may
 *  offer for this text, not finished or closed. Asked at the dispatch and again right before the send
 *  (Codex 08.12): the card's guess runs a model in between, and the target may hand over or go DONE. */
export function hqRouterAnchorTarget(
  target: string,
  chats: readonly HqRouterChat[],
  text: string,
  tabs: ReadonlySet<string> | null
): HqRouterChat | null {
  if (!tabs?.has(target)) {
    return null
  }
  const chat = hqRouterEligible(text, chats).find((entry) => entry.sessionId === target)
  return chat && chat.finished !== true && chat.state !== 'closed' ? chat : null
}
