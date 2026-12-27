// Custom build (router v4 T4, owner 08.12 «делай», variant а): a 👾 the router could only guess (a model's
// pick, a topic, the fallback) goes to the anchor's chat by itself when the dispatcher found direct, fresh,
// undisputed evidence (pulse-router-dispatch.ts); its «why here» is the anchor's chain. Otherwise the route
// stays as it was — the owner's card.
import {
  hqRouteAlternative,
  hqRouterEligible,
  type HqRoute,
  type HqRouterChat
} from '../../shared/hq-router'
import type { HqAnchorResolution } from '../../shared/hq-router-anchor'
import { HQ_ROUTER_SEND_FIRST_HOWS } from './hq-router-auto-gate'
import type { HqDispatch } from '../orca-plus/pulse/pulse-router-dispatch'
import { HQ_INTAKE_TEXT_MAX, type HqIntake } from '../../shared/hq-slack-intake'

/** The routes that are only a guess: the dispatcher may replace them. */
export const HQ_ROUTER_DISPATCH_HOWS: ReadonlySet<HqRoute['how']> = new Set([
  'model',
  'fallback',
  'none',
  'topic',
  'topics'
])

/** A guess the dispatcher may replace: not one whose exact signal was set aside on topic (Codex 18.12). */
export function hqRouterDispatchable(routed: HqRoute): boolean {
  return (
    !routed.askFirst &&
    !routed.manual &&
    HQ_ROUTER_DISPATCH_HOWS.has(routed.how) &&
    routed.topicVeto !== true
  )
}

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
  if (!call?.auto || !hqRouterDispatchable(routed)) {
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
    /** The thread's messages as Slack has them now, the card's own among them (null: unreadable, or a
     *  message of the card is missing); null when there is no thread to read — then `text` is checked. */
    thread: (() => Promise<readonly string[] | null>) | null
    chats: () => Promise<HqRouterChat[]>
    /** The chats as they are now, synchronously (hqRouterChatsNow): fresh state, the target's plans read
     *  again. Throws when they cannot be read. */
    chatsNow: (target: string, tabs: ReadonlySet<string> | null) => HqRouterChat[]
    /** Whether the dispatcher, asked again, still sends to this target by itself. */
    dispatched: () => boolean
    tabs: () => ReadonlySet<string> | null
    /** The text the send will forward, from the thread's last read (Codex r3 on #172); absent: `text`. */
    sent?: () => string | null
  }
): Promise<boolean> {
  try {
    const thread = deps.thread ? await deps.thread() : []
    // Why (Codex r1 09.12): a thread that could not be read is not an empty one.
    if (thread === null) {
      return false
    }
    const chats = await deps.chats()
    // Why the snapshot alone (ship review 09.12 r5): the card's text predates any edit; an old task id in
    // it could still qualify a done chat after Slack's message names another.
    const text = deps.thread ? thread.join('\n') : deps.text
    // Why the forwarded text as well (Codex r1, r3 on #172): it must name this target too — an edit in
    // Slack must not pass a request the chat was never meant for. The card's copy stays a check.
    const sent = deps.sent ? deps.sent() : deps.text
    if (sent === null) {
      return false
    }
    const texts = deps.thread ? [text, deps.text, sent] : [text]
    const takes = (list: HqRouterChat[], tabs: ReadonlySet<string> | null, anyTab: boolean) =>
      texts.every((entry) => hqRouterAnchorTarget(target, list, entry, tabs, anyTab) !== null)
    if (!deps.dispatched() || !takes(chats, null, true)) {
      return false
    }
    // Why this order (ship review 09.12): the thread read again is the last await — a reply edited during the
    // plan scan shows there. After it only synchronous checks run, so nothing changes between them and the
    // send: the dispatcher, then the chats recomputed now (a turn ended, a row gone DONE or a Lead line
    // rewritten during the reads) with the tabs.
    const again = deps.thread ? await deps.thread() : []
    if (again === null || again.join('\u0000') !== thread.join('\u0000')) {
      return false
    }
    const tabs = deps.tabs()
    return deps.dispatched() && takes(deps.chatsNow(target, tabs), tabs, false)
  } catch (error) {
    console.warn('[hq-router] anchor recheck failed', error)
    return false
  }
}

/** The card as the send forwards it: its marked messages' text as the recheck last read them, each on one
 *  line (security review on #172: a message's own line breaks must not fake a speaker line); null with no
 *  read, and for a card holding the whole thread — its labeled thread is not rebuilt here, so it waits for
 *  «Send». */
export function hqIntakeWithSlackText(
  intake: HqIntake,
  read: { texts: readonly string[]; marked: readonly string[] } | null
): HqIntake | null {
  if (!read || intake.wholeThread) {
    return null
  }
  const text = read.marked.map((entry) => entry.replace(/\s+/g, ' ').trim()).join('\n')
  // Why (Codex r3 on #172): an edit in Slack may change the links and files the card lists; they are not
  // re-extracted here, so an edited card waits for «Send» instead of forwarding stale links.
  const flat = (value: string): string => value.replace(/\s+/g, ' ').trim()
  if (flat(text) !== flat(intake.text)) {
    return null
  }
  return { ...intake, text: text.slice(0, HQ_INTAKE_TEXT_MAX) }
}

/** A DM with no thread: the chat that wrote last there is offered first on the card, never its address.
 *  Why not beside a thread or crumb route: a refused send passes on to the alternatives by itself. */
export function withDmWriter(
  route: HqRoute,
  hint: HqAnchorResolution | null,
  chats: readonly HqRouterChat[]
): HqRoute {
  const writer =
    hint?.ok && hint.anchor.via === 'dm' && !hint.revive
      ? chats.find((chat) => chat.sessionId === hint.target)
      : undefined
  if (
    !writer ||
    writer.sessionId === route.target ||
    route.how === 'new-mark' ||
    HQ_ROUTER_SEND_FIRST_HOWS.has(route.how)
  ) {
    return route
  }
  return {
    ...route,
    alternatives: [
      hqRouteAlternative(writer),
      ...route.alternatives.filter((other) => other.sessionId !== writer.sessionId)
    ].slice(0, 2)
  }
}
