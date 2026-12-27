import { holdIntake } from './hq-incoming-hold'
// Fresh, unassigned requests go to a verified project lead or an internal HQ review.
import { hqRouterMaySend } from './hq-router-mode'
import {
  hqRouterDispatcherPrompt,
  hqRouterNoChatChoice,
  hqRouterNoChatMayStart
} from '../../shared/hq-router-fallback'
import { hqIntakePrompt, type HqIntake } from '../../shared/hq-slack-intake'
import { hqIntakeMessages } from './hq-router-taken'
import { hqTriageCandidate } from './hq-router-triage'
import { hqRouterLogKey } from './hq-intake-close-route'
import { limitRefusal, withLimit, withStop } from './hq-router-no-chat-limit'
import { hqRouterAttempts, HQ_ROUTER_START_TRIES } from './hq-router-attempts'
import {
  hqRouterRefusal,
  type HqRouterPending,
  type HqRouterPlaced,
  type HqRouterRefused,
  type HqRouterStarted
} from './hq-router-start-result'
import { hqRouterStopRetries } from '../../shared/hq-router-stop'
import { hqRouterNoteOnce, hqRouterQuietWhy } from './hq-router-quiet-note'
import { placedIn, triageCard } from './hq-router-no-chat-card'
import { appendToHqChat, authorHqChat, notWaiting, waiting } from './hq-router-author-chat'

export { HQ_ROUTER_AUTHOR_CHAT_MS } from './hq-router-author-chat'

export type HqRouterNoChatDeps = {
  /** Earliest message eligible for internal review. Null disables review. */
  triageSince?: () => number | null
  autoOn: () => boolean
  /** False when the owner turned the router off; absent = on. */
  routerOn?: () => boolean
  /** The HQ repo: never «the project» of a message. */
  hqRepoId: () => string | null
  /** True when the chat's session no longer exists — nothing can bring it back. */
  gone: (chat: string) => boolean
  /** Claude's free limit now, percent; null when unknown (then nothing starts by itself). */
  freePercent: () => number | null
  minFree: () => number
  /** A new chat in the repo's workspace (HQ's own for null) that took `prompt`, or what became of it. */
  start: (
    repoId: string | null,
    prompt: string,
    card: HqIntake,
    currentSource?: () => boolean
  ) => Promise<HqRouterStarted | HqRouterPending | HqRouterRefused>
  /** The router's record of sends for this message (router_sends), oldest first. */
  sends: (key: string) => readonly { chat: string; at: number; refusedAt: number | null }[]
  recordSend: (key: string, chat: string, at: number) => void
  /** Marks the message's open log row as the router's own, so its outcome can be written. */
  markAuto: (key: string) => void
  rewriteOutcome: (
    key: string,
    input: { chosen: string; at: number; reason: string; by: 'router' }
  ) => void
  /** The chat the router's own send of this card still waits in; the owner's send gives none. */
  waitingIn?: (card: HqIntake) => string | null
  /** The router's chat for this card is being opened: no session record yet. `sent`: where it went. */
  opening?: (card: HqIntake, sent: { chat: string; at: number } | null) => boolean
  /** Router A T4c: hands one more message to an open HQ chat. */
  append?: (
    chat: string,
    card: HqIntake,
    /** The chat has taken nothing yet: the message carries the whole instruction. */
    fresh?: boolean
  ) => Promise<'accepted' | HqRouterPending | HqRouterRefused>
  now: () => number
}

/** The card with its no-chat pick when it has no live chat; the same card otherwise or once placed. */
export function withNoChat(
  card: HqIntake,
  deps: Pick<HqRouterNoChatDeps, 'gone' | 'hqRepoId'>
): HqIntake {
  const route = card.route
  // Why the target: a review that placed it nowhere names the stop and keeps the guessed chat.
  if (!route || route.how === 'new-mark' || (card.noChat && route.target === 'new')) {
    return card
  }
  if (route.target !== 'new' && !deps.gone(route.target)) {
    return card
  }
  // Why (20.12): a rule naming HQ outranks the guess from the text, so the new chat is an HQ one.
  const noChat = hqRouterNoChatChoice(
    route.hqTarget
      ? []
      : [
          { repoId: route.repoId, project: route.project },
          { repoId: card.repoId, project: card.project }
        ],
    deps.hqRepoId()
  )
  const stop = card.noChat?.stop
  return {
    ...card,
    noChat: stop ? { ...noChat, stop } : noChat,
    route: { ...route, target: 'new', level: 'new' }
  }
}

/** A 👾 the router placed by a signal or a model — not a 🆕, a «no model answered», a paste or a mention. */
function mayStartItself(card: HqIntake): boolean {
  const how = card.route?.how
  return (
    !card.pasted &&
    card.via !== 'mention' &&
    how !== 'new-mark' &&
    how !== 'fallback' &&
    card.route?.askFirst !== true &&
    card.route?.manual !== true &&
    // Why: a thread's address waits for the owner's «Send»; its chat closing does not give that away.
    (card.route?.how !== 'anchor' || card.route.auto)
  )
}

const attempts = new WeakMap<HqRouterNoChatDeps, ReturnType<typeof hqRouterAttempts>>()

/** Starts the card's no-chat pick: the card as sent or as waiting for its receipt, or why it did not start. */
export async function startNoChat(
  card: HqIntake,
  deps: HqRouterNoChatDeps,
  currentSource?: () => boolean
): Promise<HqRouterPlaced | HqRouterRefused> {
  const noChat = card.noChat
  if (!card.route || !noChat) {
    return { refused: 'error' }
  }
  const hq = noChat.pick === 'hq'
  const forward = hqIntakePrompt(card, {
    projectName: hq ? null : (noChat.project?.name ?? null),
    note: '',
    triage: hq
  })
  const at = deps.now()
  const started = await deps
    .start(
      hq ? null : (noChat.project?.repoId ?? null),
      hq ? hqRouterDispatcherPrompt(forward) : forward,
      card,
      currentSource
    )
    .catch(hqRouterRefusal)
  if ('refused' in started) {
    return started
  }
  const destination = started.project
    ? {
        pick: 'project' as const,
        project: started.project,
        why: 'Verified project lead'
      }
    : noChat
  if (!('pending' in started) && card.channel !== 'clickup') {
    const key = hqRouterLogKey(card)
    const messages = hqIntakeMessages(card)
    for (const message of messages.length ? messages : [card]) {
      deps.recordSend(hqRouterLogKey(message), started.sessionId, at)
    }
    deps.markAuto(key)
    deps.rewriteOutcome(key, {
      chosen: started.sessionId,
      at,
      reason: `no-chat-${destination.pick}`,
      by: 'router'
    })
  }
  if ('pending' in started) {
    return { ...started, card: { ...placedIn(card, started.project), noChat: destination } }
  }
  const title =
    destination.pick === 'hq'
      ? `HQ chat · ${card.text.replace(/\s+/g, ' ').trim().slice(0, 60)}`
      : started.title
  return {
    insteadOf: started.insteadOf,
    card: {
      ...placedIn(card, started.project),
      noChat: destination,
      sent: { chat: started.sessionId, title, at }
    }
  }
}

/**
 * The poll's part, after send-first: every open card not sent yet gets its no-chat pick when it has no
 * live chat; a 👾 card new this poll (not raised before) starts it by itself when the limit has room.
 */
export async function applyNoChat(
  cards: Map<string, HqIntake>,
  raised: ReadonlyMap<string, unknown>,
  upgraded: Set<string>,
  deps: HqRouterNoChatDeps | undefined,
  noteMark?: (key: string, outcome: string) => void,
  handled: ReadonlySet<string> = new Set(),
  /** Router v3 T1: the 🤖 on the message once the new chat took it. */
  taken?: (card: HqIntake, on: boolean) => void,
  currentSource?: () => boolean
): Promise<void> {
  if (!deps) {
    return
  }
  for (const [key, held] of cards) {
    const card = notWaiting(held)
    const since = deps.triageSince?.()
    const review =
      since != null &&
      card.at >= since &&
      card.at <= deps.now() &&
      hqTriageCandidate(card, deps.gone)
    if (
      holdIntake(card) ||
      handled.has(key) ||
      !card.route ||
      card.sent ||
      (card.notMine?.length && !review)
    ) {
      continue
    }
    const placed = review ? triageCard(card) : withNoChat(card, deps)
    // Why: a poll that started the chat but crashed before saving the card — the record has the send.
    const earlier = deps.sends(hqRouterLogKey(card)).findLast((send) => send.refusedAt === null)
    if (earlier && placed.noChat) {
      cards.set(key, {
        ...withStop(withLimit(placed, null), null),
        deliveryPending: undefined,
        sent: { chat: earlier.chat, title: null, at: earlier.at }
      })
      if (raised.has(key)) {
        upgraded.add(key)
      }
      continue
    }
    // Why: it was submitted once; only its receipt may settle it (hq-project-receipts).
    if (card.deliveryPending) {
      continue
    }
    let next = review ? card : placed
    const tried = attempts.get(deps) ?? hqRouterAttempts()
    const messages = hqIntakeMessages(card)
    const keys = messages.length ? messages.map(hqRouterLogKey) : [hqRouterLogKey(card)]
    const stop = card.noChat?.stop
    const wanted =
      placed.noChat &&
      placed.route?.target === 'new' &&
      // Why from the card: a rule's refusal, or a message a chat gave back, outlives a restart.
      (!stop || hqRouterStopRetries(stop)) &&
      (deps.routerOn?.() ?? true) &&
      hqRouterMaySend(card) &&
      (review ||
        ((!raised.has(key) || tried.due(keys, deps.now())) &&
          mayStartItself(placed) &&
          deps.autoOn())) &&
      tried.open(keys, deps.now()) &&
      keys.every((id) => deps.sends(id).every((send) => send.refusedAt !== null))
    const free = wanted ? deps.freePercent() : null
    const min = wanted ? deps.minFree() : 0
    const refused = wanted && !!placed.noChat && !hqRouterNoChatMayStart(free, min)
    const mayStart = wanted && hqRouterNoChatMayStart(free, min)
    const found = mayStart && review ? authorHqChat(cards, held, deps) : null
    if (refused && !review) {
      next = limitRefusal(placed, free, min, (note) => noteMark?.(key, note))
    } else if (found === 'wait' && !currentSource) {
      // Why not a ClickUp comment: it is current only for the read that brought it, so nothing calls again.
      next = waiting(held, placed)
      const line = 'no chat → waiting for an earlier message of the author'
      hqRouterNoteOnce(deps, key, line, noteMark)
    } else if (mayStart) {
      const open = found === 'wait' ? null : found
      attempts.set(deps, tried)
      const count = tried.reserve(keys)
      const clean = withStop(withLimit(placed, null), null)
      const result = open
        ? await appendToHqChat(clean, open, deps)
        : await startNoChat(clean, deps, currentSource)
      if ('refused' in result) {
        // Why: a ClickUp comment is current only for the read that brought it, so nothing calls again.
        const again = !currentSource && tried.again(keys, result.refused, deps.now())
        next = withStop(
          withLimit(next, null),
          result.refused,
          withNoChat(card, deps).noChat ?? placed.noChat
        )
        noteMark?.(
          key,
          `no chat → start failed: ${result.refused}, ${again ? `try ${count} of ${HQ_ROUTER_START_TRIES}` : 'the card asks'}`
        )
      } else {
        const past = result.insteadOf ? ` (${result.insteadOf})` : ''
        if (result.pending) {
          next = { ...(result.submitted ? result.card : card), deliveryPending: true }
          if (result.submitted) {
            taken?.(next, true)
          }
          noteMark?.(key, `no chat → waiting in ${result.sessionId ?? 'an earlier send'}${past}`)
        } else {
          next = result.card
          taken?.(next, true)
          noteMark?.(key, `no chat → sent to ${next.noChat?.pick} ${next.sent?.chat}${past}`)
        }
      }
    } else {
      // Why (Codex 22.12): the refusal stays on the card until a send clears it, and a review card shows it too.
      if (refused) {
        next = limitRefusal(placed, free, min, () => undefined)
      }
      // Why (T16): every refusal here was silent, so a new message that started nothing left no trace.
      const done =
        !wanted &&
        keys.some((id) => tried.has(id) || deps.sends(id).some((s) => s.refusedAt === null))
      if (placed.noChat && !done) {
        hqRouterNoteOnce(
          deps,
          key,
          wanted
            ? `no chat → HQ review not started: ${free === null || !Number.isFinite(free) ? 'Claude limit unknown' : `${Math.floor(free)}% free < ${min}%`}`
            : `no chat → left on the card: ${stop ? `tried before, ${stop}` : hqRouterQuietWhy(placed, since, raised.has(key), deps)}`,
          noteMark
        )
      }
    }
    if (next !== held) {
      cards.set(key, next)
      if (raised.has(key)) {
        upgraded.add(key)
      }
    }
  }
}

let provided: HqRouterNoChatDeps | undefined

/** Set once Orca+ has its stores and rate limits (the bell's registration); until then the step is off. */
export function provideHqRouterNoChat(deps: HqRouterNoChatDeps | undefined): void {
  provided = deps
}

export function hqRouterNoChatNow(): HqRouterNoChatDeps | undefined {
  return provided
}
