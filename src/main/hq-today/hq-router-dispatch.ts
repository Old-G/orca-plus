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
  tabs: ReadonlySet<string> | null,
  /** Skip the tab check (the recheck asks the tabs last). */
  anyTab = false
): HqRouterChat | null {
  if (!anyTab && !tabs?.has(target)) {
    return null
  }
  const chat = hqRouterEligible(text, chats).find((entry) => entry.sessionId === target)
  return chat && chat.finished !== true && chat.state !== 'closed' ? chat : null
}

/** The recheck right before an anchor's send: fresh chats and tabs, and the same text the dispatch
 *  checked — the message and its thread (Codex 09.12: a «Thanks» in a thread about another task must not
 *  pass on the message alone). Any read that fails sends nothing. Ship review 09.12: the full scan of the
 *  plans takes a while, so the target's own plans and the thread are read once more after it; a change in
 *  either sends nothing. */
export async function hqRouterAnchorRecheck(
  target: string,
  deps: {
    text: string
    /** The thread's messages, read again (null: no Slack reader); null when the message has no thread. */
    thread: (() => Promise<readonly string[] | null>) | null
    chats: () => Promise<HqRouterChat[]>
    /** The target's plans read again after the scan, synchronously: whether they still say what the scan
     *  read. */
    plansHold: (target: string) => boolean
    /** Whether the dispatcher, asked again, still sends to this target by itself. */
    dispatched: () => boolean
    tabs: () => ReadonlySet<string> | null
  }
): Promise<boolean> {
  try {
    const thread = deps.thread ? await deps.thread() : []
    // Why (Codex r1 09.12): a thread that could not be read is not an empty one.
    if (thread === null) {
      return false
    }
    const chats = await deps.chats()
    const text = [deps.text, ...thread].join('\n')
    if (!deps.dispatched() || hqRouterAnchorTarget(target, chats, text, null, true) === null) {
      return false
    }
    // Why this order (ship review 09.12, Codex r3 on #166): the thread read again is the last await — a reply
    // edited during the plan scan shows there; after it only synchronous checks run, so nothing can change
    // between them and the send: the target's plans read again (a row gone DONE, a Lead line rewritten
    // after the scan read its file), the dispatcher, the tabs.
    const again = deps.thread ? await deps.thread() : []
    if (again === null || again.join('\u0000') !== thread.join('\u0000')) {
      return false
    }
    if (!deps.plansHold(target)) {
      return false
    }
    // Why the dispatcher and the tabs again (Codex r1): another chat on the task woken, or a tab closed,
    // during the reads must not let the send through.
    return deps.dispatched() && hqRouterAnchorTarget(target, chats, text, deps.tabs()) !== null
  } catch (error) {
    console.warn('[hq-router] anchor recheck failed', error)
    return false
  }
}
