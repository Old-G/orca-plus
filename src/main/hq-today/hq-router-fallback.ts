import { holdIntake } from './hq-incoming-hold'
// Fresh, unassigned requests go to a verified project lead or an internal HQ review.
import {
  hqRouterDispatcherPrompt,
  hqRouterNoChatChoice,
  hqRouterNoChatMayStart
} from '../../shared/hq-router-fallback'
import { hqIntakePrompt, type HqIntake } from '../../shared/hq-slack-intake'
import { hqIntakeMessages } from './hq-router-taken'
import { hqTriageCandidate } from './hq-router-triage'
import { hqRouterLogKey } from './hq-intake-close-route'
import { limitRefusal, withLimit } from './hq-router-no-chat-limit'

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
  /** A new chat in the repo's workspace (HQ's own for null) that took `prompt`; null when it did not start. */
  start: (
    repoId: string | null,
    prompt: string,
    card: HqIntake,
    currentSource?: () => boolean
  ) => Promise<{
    sessionId: string
    title: string
    project?: { repoId: string; name: string }
  } | null>
  /** The router's record of sends for this message (router_sends), oldest first. */
  sends: (key: string) => readonly { chat: string; at: number; refusedAt: number | null }[]
  recordSend: (key: string, chat: string, at: number) => void
  /** Marks the message's open log row as the router's own, so its outcome can be written. */
  markAuto: (key: string) => void
  rewriteOutcome: (
    key: string,
    input: { chosen: string; at: number; reason: string; by: 'router' }
  ) => void
  /** Router A T4c: hands one more message to an open HQ chat; false when it did not take it. */
  append?: (chat: string, card: HqIntake) => Promise<boolean>
  now: () => number
}

/** Router A T4c (owner 21.12): one HQ chat per author an hour; later messages join it. */
export const HQ_ROUTER_AUTHOR_CHAT_MS = 60 * 60_000

/** The card with its no-chat pick when it has no live chat; the same card otherwise or once placed. */
export function withNoChat(
  card: HqIntake,
  deps: Pick<HqRouterNoChatDeps, 'gone' | 'hqRepoId'>
): HqIntake {
  const route = card.route
  if (!route || route.how === 'new-mark' || card.noChat) {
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
  return { ...card, noChat, route: { ...route, target: 'new', level: 'new' } }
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
    card.route?.manual !== true
  )
}

const attempts = new WeakMap<HqRouterNoChatDeps, Set<string>>()

function triageCard(card: HqIntake): HqIntake {
  const route = card.route
  if (!route) {
    return card
  }
  return {
    ...card,
    noChat: { pick: 'hq', project: null, why: 'No confirmed chat. HQ will check the request.' },
    route: {
      ...route,
      target: 'new',
      level: 'new',
      targetTitle: null,
      worktreeId: null,
      repoId: null,
      project: null,
      askFirst: undefined,
      manual: undefined,
      why: 'HQ review before choosing a project or preparing a reply'
    }
  }
}

/** Starts the card's no-chat pick; the card as sent, or null when it did not start. */
export async function startNoChat(
  card: HqIntake,
  deps: HqRouterNoChatDeps,
  currentSource?: () => boolean
): Promise<HqIntake | null> {
  const noChat = card.noChat
  if (!card.route || !noChat) {
    return null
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
    .catch(() => null)
  if (!started) {
    return null
  }
  const destination = started.project
    ? {
        pick: 'project' as const,
        project: started.project,
        why: 'Verified project lead'
      }
    : noChat
  if (card.channel !== 'clickup') {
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
  const title =
    destination.pick === 'hq'
      ? `HQ chat · ${card.text.replace(/\s+/g, ' ').trim().slice(0, 60)}`
      : started.title
  const routed = started.project
    ? {
        ...card,
        repoId: started.project.repoId,
        project: started.project.name,
        route: {
          ...card.route,
          repoId: started.project.repoId,
          project: started.project.name,
          why: destination.why
        }
      }
    : card
  return { ...routed, noChat: destination, sent: { chat: started.sessionId, title, at } }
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
  for (const [key, card] of cards) {
    const since = deps.triageSince?.()
    const review =
      since != null && card.at >= since && card.at <= deps.now() && hqTriageCandidate(card)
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
        ...withLimit(placed, null),
        sent: { chat: earlier.chat, title: null, at: earlier.at }
      })
      if (raised.has(key)) {
        upgraded.add(key)
      }
      continue
    }
    let next = review ? card : placed
    const tried = attempts.get(deps) ?? new Set<string>()
    const messages = hqIntakeMessages(card)
    const keys = messages.length ? messages.map(hqRouterLogKey) : [hqRouterLogKey(card)]
    const wanted =
      placed.noChat &&
      (deps.routerOn?.() ?? true) &&
      (review || (!raised.has(key) && mayStartItself(placed) && deps.autoOn())) &&
      keys.every((id) => !tried.has(id) && deps.sends(id).every((send) => send.refusedAt !== null))
    const free = wanted ? deps.freePercent() : null
    const min = wanted ? deps.minFree() : 0
    if (wanted && placed.noChat && !hqRouterNoChatMayStart(free, min) && !review) {
      next = limitRefusal(placed, free, min, (note) => noteMark?.(key, note))
    } else if (wanted && hqRouterNoChatMayStart(free, min)) {
      // Reserve all fragments before the asynchronous launch. A failed launch leaves a manual card.
      attempts.set(deps, tried)
      keys.forEach((id) => tried.add(id))
      const open = review ? authorHqChat(cards, card, deps) : null
      const clean = withLimit(placed, null)
      next =
        (open
          ? await appendToHqChat(clean, open, deps)
          : await startNoChat(clean, deps, currentSource)) ?? withLimit(next, null)
      if (next.sent) {
        taken?.(next, true)
      }
      noteMark?.(
        key,
        next.sent
          ? `no chat → sent to ${next.noChat?.pick} ${next.sent.chat}`
          : 'no chat → start failed, the card asks'
      )
    } else if (placed.noChat?.limit && !review) {
      next = withLimit(placed, null)
    }
    if (next !== card) {
      cards.set(key, next)
      if (raised.has(key)) {
        upgraded.add(key)
      }
    }
  }
}

function authorOf(card: HqIntake): string | null {
  return card.authorSlackId ?? (card.author || null)
}

/** The author's HQ chat the router started or joined within the hour and still alive, if any. */
function authorHqChat(
  cards: ReadonlyMap<string, HqIntake>,
  card: HqIntake,
  deps: HqRouterNoChatDeps
): { chat: string; title: string | null } | null {
  const author = authorOf(card)
  if (!author || !deps.append) {
    return null
  }
  const since = deps.now() - HQ_ROUTER_AUTHOR_CHAT_MS
  for (const other of cards.values()) {
    const sent = other.sent
    if (
      other !== card &&
      sent &&
      other.noChat?.pick === 'hq' &&
      authorOf(other) === author &&
      // Why: another room's HQ chat must not see this room's messages.
      other.route?.scope === card.route?.scope &&
      sent.at >= since &&
      !deps.gone(sent.chat)
    ) {
      return { chat: sent.chat, title: sent.title }
    }
  }
  return null
}

async function appendToHqChat(
  card: HqIntake,
  open: { chat: string; title: string | null },
  deps: HqRouterNoChatDeps
): Promise<HqIntake | null> {
  const took = await (deps.append?.(open.chat, card) ?? Promise.resolve(false)).catch(() => false)
  if (!took) {
    return null
  }
  const at = deps.now()
  if (card.channel !== 'clickup') {
    const key = hqRouterLogKey(card)
    const messages = hqIntakeMessages(card)
    for (const message of messages.length ? messages : [card]) {
      deps.recordSend(hqRouterLogKey(message), open.chat, at)
    }
    deps.markAuto(key)
    deps.rewriteOutcome(key, { chosen: open.chat, at, reason: 'no-chat-hq-author', by: 'router' })
  }
  return { ...card, sent: { chat: open.chat, title: open.title, at } }
}

let provided: HqRouterNoChatDeps | undefined

/** Set once Orca+ has its stores and rate limits (the bell's registration); until then the step is off. */
export function provideHqRouterNoChat(deps: HqRouterNoChatDeps | undefined): void {
  provided = deps
}

export function hqRouterNoChatNow(): HqRouterNoChatDeps | undefined {
  return provided
}
