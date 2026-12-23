// Custom build (hq-router auto classes, router v2 T4, owner 28.11): the gate between a 👾's route and its
// send by itself — the route's class against the router log, by the thresholds in the settings.
import type { HqRoute } from '../../shared/hq-router'
import { hqRouterAutoStatus, hqRouterAutoThresholds } from '../../shared/hq-router-auto'
import type { RouterLogEntry } from '../orca-plus/pulse/pulse-router-graph'

const DAY_MS = 24 * 60 * 60_000

/**
 * Router v2 T4: a 🆕 keeps its own send; any other route sends by itself only when its class passes the
 * thresholds in the settings over the router log — a model's pick has no class and never does, nor a
 * weak route (T11).
 */
export function withAutoGate(
  route: HqRoute,
  settings: { hqRouterAuto?: Parameters<typeof hqRouterAutoThresholds>[0] },
  router: { autoRecords: (since: number) => Map<string, { n: number; right: number }> },
  now: number = Date.now()
): HqRoute {
  if (route.askFirst) {
    return { ...route, auto: false, sendFirst: undefined }
  }
  // Router v4 T4: the dispatcher's send by the anchor is decided already (its own evidence rule).
  if (route.how === 'new-mark' || route.how === 'anchor') {
    return route
  }
  // Router v4 T6 (lead 16.12, P2): an open waiting on the author does not prove the answer is about it.
  if (!questionProven(route) || conflictsWithThread(route)) {
    return unprovenQuestion(route)
  }
  // Why (Codex 04.12): a weak route (topic, crumb) waits for «Send» whatever its class's record (T11).
  if (!route.autoClass || route.target === 'new' || !HQ_ROUTER_SEND_FIRST_HOWS.has(route.how)) {
    return { ...route, auto: false }
  }
  const thresholds = hqRouterAutoThresholds(settings.hqRouterAuto)
  const records = router.autoRecords(now - thresholds.days * DAY_MS)
  const status = hqRouterAutoStatus(route.autoClass, records.get(route.autoClass), thresholds)
  return { ...route, auto: status.auto }
}

/**
 * The route a draft takes and its line in the router log: a 👾 (`mark`) through the auto gate, any other
 * draft (a pasted link or text, a To work card) never sends by itself.
 */
export function gateAndLogRoute(
  routed: HqRoute,
  input: {
    mark: boolean
    direct?: boolean
    settings: Parameters<typeof withAutoGate>[1] & { hqRouterSendFirst?: boolean }
    router: Parameters<typeof withAutoGate>[2] & { logRoute: (entry: RouterLogEntry) => void }
    key: string
    /** Router v4 T2: the marked reply's thread root, for the chat event log. */
    threadTs?: string | null
    /** Router v4 T6h: the tail of a question — a mark with its hint and a row that replaces the open one,
     *  but never auto or send-first; the owner picks the chat. */
    manual?: boolean
    /** The owner's press only (Manual, or out of a pause): nothing goes by itself, so none is logged. */
    byHand?: boolean
  },
  now: number = Date.now()
): HqRoute {
  const gated =
    input.mark && !input.manual
      ? withAutoGate(routed, input.settings, input.router, now)
      : { ...routed, auto: false }
  const done = input.manual
    ? { ...gated, sendFirst: false, manual: true }
    : input.byHand
      ? { ...gated, auto: false, sendFirst: false }
      : withSendFirst(gated, input.mark, input.settings)
  input.router.logRoute({
    key: input.key,
    at: now,
    how: done.how,
    target: done.target,
    top: [done.target, ...done.alternatives.map((other) => other.sessionId)].slice(0, 3),
    // Why (T5): the middle zone sends too, so its row is auto=1; a failed send writes it back to 0.
    auto: done.auto || done.sendFirst === true,
    autoClass: done.autoClass,
    replace: input.mark || input.direct === true,
    // Router v4 T2: the owner's reaction for the chat event log; a paste or a To work card has none.
    mark: input.mark ? (done.how === 'new-mark' ? 'new' : 'intake') : null,
    threadTs: input.threadTs ?? null
  })
  return done
}

/**
 * Router A T4c (owner 21.12, rows 1–4): only the thread a chat already works in and an exact reply to a
 * chat's message send by themselves; `question` and `ref` sent ~40% astray, so they go to an HQ chat.
 */
export const HQ_ROUTER_SEND_FIRST_HOWS: ReadonlySet<HqRoute['how']> = new Set(['thread', 'crumb'])

/**
 * Router v4 T6 (lead 16.12, after P2: 10 of 17 `question` sends were refused by the chat): a `question`
 * route — a chat waits on the author — sends by itself only with the anchor's evidence for the same chat
 * (our message in this thread; in a DM with no thread, our last message to this person came from it).
 * Any other route is not asked.
 */
export function questionProven(route: HqRoute): boolean {
  return (
    route.how !== 'question' || (!!route.anchor?.target && route.anchor.target === route.target)
  )
}

function conflictsWithThread(route: HqRoute): boolean {
  return route.how === 'thread' && !!route.anchor?.target && route.anchor.target !== route.target
}

/** A `question` route with no anchor behind it: the owner's card, its pick shown as the hint. */
function unprovenQuestion(route: HqRoute): HqRoute {
  const note = route.anchor?.target
    ? 'our last message to them came from another chat'
    : 'no message of ours to them names this chat'
  return {
    ...route,
    auto: false,
    sendFirst: undefined,
    askFirst: true,
    why: `${route.why} — check: ${note}`
  }
}

/**
 * Router v2 T5 (owner 28.11): the middle zone — a 👾 whose route names a chat by a strong signal but did
 * not pass the gate (its class is still gathering) goes to that chat at once, with «check first»; on by
 * default, `hqRouterSendFirst: false` keeps the card waiting for «Send». A 🆕, a «new chat» pick, a guess
 * (T11: model, topic, crumb, fallback) and any draft that is not a 👾 never do.
 */
export function withSendFirst(
  route: HqRoute,
  mark: boolean,
  settings: { hqRouterSendFirst?: boolean }
): HqRoute {
  const middle =
    mark &&
    !route.auto &&
    HQ_ROUTER_SEND_FIRST_HOWS.has(route.how) &&
    route.target !== 'new' &&
    route.askFirst !== true &&
    questionProven(route) &&
    !conflictsWithThread(route) &&
    settings.hqRouterSendFirst !== false
  return middle ? { ...route, sendFirst: true } : route
}

/** Router v4 T6 (Codex r1): the chat the anchor proves — none in a group DM with no thread (our last message
 *  there may have been to someone else; the dispatcher refuses it as `group` too). */
export function anchorProofTarget(
  hint: { ok: true; target: string; anchor: { via: 'thread' | 'dm' } } | { ok: false },
  venue: 'dm' | 'group' | 'channel'
): string | null {
  return hint.ok && !(venue === 'group' && hint.anchor.via === 'dm') ? hint.target : null
}
