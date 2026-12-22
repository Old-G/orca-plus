import {
  HQ_DM_BURST_GAP_MS,
  hqDmNeedsReview,
  hqDmReadyAt,
  hqIsDirectDm
} from '../../shared/hq-dm-burst'
import { hqDmContinuation, hqDmTopicBreak } from '../../shared/hq-dm-burst-topic'
import { hqIntakeKey, type HqIntake } from '../../shared/hq-slack-intake'
import { hqRouterNoChatNow } from './hq-router-fallback'
import { hqRouterLogKey } from './hq-intake-close-route'
import { hqIntakeMessages } from './hq-router-taken'
import type { HqSlackIntakeDeps } from './hq-slack-intake'
import { hqDirectCard, hqMayAnswerDm, hqForwarderMayTake } from './hq-slack-request-cards'

function previous(card: HqIntake, prior: HqIntake[]): HqIntake | undefined {
  return prior
    .filter(
      (other) =>
        other.ts !== card.ts &&
        other.channel === card.channel &&
        other.threadTs === card.threadTs &&
        other.authorSlackId &&
        other.authorSlackId === card.authorSlackId &&
        (other.lastAt ?? other.at) <= card.at &&
        card.at - (other.lastAt ?? other.at) <= HQ_DM_BURST_GAP_MS
    )
    .sort((a, b) => (b.lastAt ?? b.at) - (a.lastAt ?? a.at))[0]
}

// A search may first return the ends of a burst. Its later-discovered middle needs a fresh decision.
function arrivedInsideHandledBurst(
  card: HqIntake,
  prior: HqIntake[],
  handled: ReadonlySet<string>
) {
  return prior.some(
    (other) =>
      other.channel === card.channel &&
      other.threadTs === card.threadTs &&
      !!other.authorSlackId &&
      other.authorSlackId === card.authorSlackId &&
      (other.sent || other.taken || handled.has(hqIntakeKey(other))) &&
      other.lastAt !== undefined &&
      other.at <= card.at &&
      card.at <= other.lastAt &&
      other.ts !== card.ts &&
      !other.more?.includes(card.ts)
  )
}

async function follow(
  deps: HqSlackIntakeDeps,
  head: HqIntake,
  card: HqIntake,
  maySend: boolean
): Promise<HqIntake | null> {
  const choice = deps.ownerChoice?.(head)
  const target = choice ?? head.sent?.chat ?? head.taken?.chat ?? head.route?.target
  if (
    !target ||
    target === 'new' ||
    !deps.routeAllowed ||
    !(await deps.routeAllowed(head, target).catch(() => false))
  ) {
    return card
  }
  const sameChat = target === head.route?.target
  const suggestion: HqIntake = {
    ...card,
    route: {
      ...head.route,
      scope: head.route?.scope ?? head.sourceScope,
      target,
      targetTitle: sameChat
        ? (head.route?.targetTitle ?? null)
        : head.sent?.chat === target
          ? head.sent.title
          : null,
      level: 'worker',
      how: 'thread',
      why: choice
        ? 'You chose this chat for the previous message.'
        : 'Suggested from the previous message in this DM.',
      repoId: sameChat ? (head.route?.repoId ?? null) : null,
      project: sameChat ? (head.route?.project ?? null) : null,
      worktreeId: sameChat ? head.route?.worktreeId : undefined,
      anchor: undefined,
      dmContext: undefined,
      alternatives: [],
      model: null,
      confidence: null,
      auto: false,
      manual: true,
      sendFirst: false
    }
  }
  if (!(await deps.routeAllowed(suggestion, target).catch(() => false))) {
    return card
  }
  const sender = deps.sendFirst
  if (
    !choice ||
    !sender ||
    !maySend ||
    card.route?.manual ||
    !hqDmContinuation([head.text, ...head.links].join('\n'), [card.text, ...card.links].join('\n'))
  ) {
    return suggestion
  }
  const messages = hqIntakeMessages(card)
  const ready = await Promise.resolve()
    .then(() => sender.candidate(target))
    .catch(() => false)
  // The owner may have cancelled or rerouted while the chat was being checked.
  const current = () =>
    deps.ownerChoice?.(head) === target &&
    !deps.handled?.().has(hqIntakeKey(card)) &&
    messages.every((message) => sender.sends(hqRouterLogKey(message)).length === 0)
  if (!ready || !current()) {
    return suggestion
  }
  const at = sender.now()
  if (!(await sender.deliver(target, suggestion, current).catch(() => false))) {
    return suggestion
  }
  for (const message of messages) {
    sender.recordSend(hqRouterLogKey(message), target, at)
  }
  sender.taken?.(card, true)
  return null
}

/** The card is visible during collection. Only the model and any automatic start wait. */
export async function prepareDirectRequests(
  deps: HqSlackIntakeDeps,
  cards: Map<string, HqIntake>,
  prior: HqIntake[],
  handled: ReadonlySet<string>,
  upgraded: Set<string>,
  fresh: ReadonlySet<string>
): Promise<{
  held: Set<string>
  manual: Set<string>
  reviewOnly: Set<string>
  /** Fits a question the forwarder does not watch here: manual, unless its own thread names the chat. */
  loose: Set<string>
}> {
  const held = new Set<string>()
  const manual = new Set<string>()
  const loose = new Set<string>()
  const reviewOnly = new Set<string>()
  const waitings = fresh.size ? (deps.dmWaitings?.() ?? []) : []
  for (const [key, original] of cards) {
    if (!original.directRequest || handled.has(key) || original.sent || original.taken) {
      continue
    }
    if (!fresh.has(key)) {
      held.add(key)
      continue
    }
    let card = original
    if (card.route && deps.routeAllowed && !(await deps.routeAllowed(card).catch(() => false))) {
      card = hqDirectCard(card)
      cards.set(key, card)
      upgraded.add(key)
    }
    const asked = waitings.filter((waiting) => hqMayAnswerDm(card, waiting))
    const pending = asked.length > 0
    const forwardable = asked.some((waiting) => hqForwarderMayTake(card, waiting))
    if (!hqIsDirectDm(card)) {
      if (pending) {
        ;(forwardable ? manual : loose).add(key)
      }
      continue
    }
    const readyAt = hqDmReadyAt(card)
    if (readyAt > deps.now()) {
      held.add(key)
      deps.wakeDmAt?.(readyAt)
      continue
    }
    const unclear = hqDmNeedsReview(card)
    const inside = arrivedInsideHandledBurst(card, prior, handled)
    const review = pending || inside || unclear
    if (forwardable || inside || hqDmNeedsReview(card, true)) {
      manual.add(key)
    } else {
      if (pending) {
        loose.add(key)
      }
      if (unclear) {
        reviewOnly.add(key)
      }
    }
    const head = previous(card, prior)
    if (head && !handled.has(hqIntakeKey(head)) && deps.pendingTurn?.(head)) {
      // Why: routed on its own words; still unsure, it joins that HQ chat (applyNoChat). Any other wait holds
      // it, or it would open a second one.
      const noChat = hqRouterNoChatNow()
      const chat = head.noChat?.pick === 'hq' ? noChat?.waitingIn?.(head) : null
      if (!chat || (noChat?.gone(chat) && noChat.opening?.(head, null))) {
        held.add(key)
      }
      continue
    }
    if (
      !head ||
      !(head.sent || head.taken || handled.has(hqIntakeKey(head))) ||
      hqDmTopicBreak([head.text, ...head.links].join('\n'), [card.text, ...card.links].join('\n'))
    ) {
      continue
    }
    manual.add(key)
    const suggested = await follow(deps, head, card, !review)
    if (!suggested) {
      cards.delete(key)
    } else if (suggested !== card) {
      cards.set(key, suggested)
      upgraded.add(key)
    }
  }
  return { held, manual, reviewOnly, loose }
}
