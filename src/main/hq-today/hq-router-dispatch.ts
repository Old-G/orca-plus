// Custom build (router v4 T4, owner 08.12 «делай», variant а): a 👾 the router could only guess (a model's
// pick, a topic, the fallback) goes to the anchor's chat by itself when the dispatcher found direct, fresh,
// undisputed evidence (pulse-router-dispatch.ts); its «why here» is the anchor's chain. Otherwise the route
// stays as it was — the owner's card.
import type { HqRoute, HqRouterChat } from '../../shared/hq-router'
import type { HqDispatch } from '../orca-plus/pulse/pulse-router-dispatch'

/** The routes that are only a guess: the dispatcher may replace them. */
export const HQ_ROUTER_DISPATCH_HOWS: ReadonlySet<HqRoute['how']> = new Set([
  'model',
  'fallback',
  'none',
  'topic',
  'topics'
])

/** The anchor's route in place of a guess, or the guess as it was. The target must be an open chat the
 *  router may offer (a tab, its plan not all DONE) — a chat with no tab waits for «Send». */
export function hqRouterDispatchRoute(
  routed: HqRoute,
  call: HqDispatch | null,
  chats: readonly HqRouterChat[]
): HqRoute {
  if (!call?.auto || !HQ_ROUTER_DISPATCH_HOWS.has(routed.how)) {
    return routed
  }
  const chat = chats.find((entry) => entry.sessionId === call.target)
  if (!chat || chat.finished === true || chat.state === 'closed') {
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
