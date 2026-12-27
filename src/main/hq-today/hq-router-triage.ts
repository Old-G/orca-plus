import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import { hqDmCloses } from '../../shared/hq-dm-noise'
import { hqDmQuestion, hqDmRequest } from '../../shared/hq-dm-burst-topic'
import { hqLoopAsk } from '../../shared/hq-open-loop-text'
import type { HqRoute } from '../../shared/hq-router'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import { HQ_ROUTER_SEND_FIRST_HOWS } from './hq-router-auto-gate'

export function hqUnassigned(why: string): HqRoute {
  return {
    target: 'new',
    targetTitle: null,
    repoId: null,
    project: null,
    how: 'none',
    level: 'new',
    why,
    auto: false,
    alternatives: [],
    confidence: null,
    model: null
  }
}

export function hqTriageGuess(route: HqRoute): boolean {
  return (
    !route.manual &&
    !route.askFirst &&
    !route.auto &&
    !route.sendFirst &&
    !route.anchor?.target &&
    (route.how === 'model' || route.how === 'none' || route.how === 'fallback')
  )
}

/** Router A T4c (owner 21.12): a route sure enough for a chat by itself — table rows 1–4 of T4. */
export function hqRouterSure(route: HqRoute): boolean {
  return (
    route.target !== 'new' &&
    !route.askFirst &&
    !route.manual &&
    (HQ_ROUTER_SEND_FIRST_HOWS.has(route.how) || route.how === 'anchor')
  )
}

/** A thread's address waits for the owner's «Send»; its chat closing (target `new`) does not give that away. */
export function hqRouterWaitsForSend(route: HqRoute): boolean {
  return (route.how === 'anchor' || !!route.waitsForSend) && !route.auto && !route.sendFirst
}

/** `why` of a chat guessed from the author's previous message: `how` is thread, yet nothing bound it. */
export const HQ_PREVIOUS_MESSAGE_WHY = 'Suggested from the previous message in this DM.'

/** A reply in a thread whose own chat is open. Why also `manual`: that only holds the send. */
function inKnownThread(card: HqIntake, gone?: (chat: string) => boolean): boolean {
  const { route, threadTs } = card
  return (
    !!threadTs &&
    threadTs !== card.ts &&
    !!route &&
    // Why only this breadcrumb: our Approve recorded the thread's work; any other is text anyone can paste.
    (route.how === 'thread' || (route.how === 'crumb' && route.autoClass === 'work-crumb')) &&
    route.target !== 'new' &&
    !route.guessedChat &&
    !route.askFirst &&
    route.why !== HQ_PREVIOUS_MESSAGE_WHY &&
    !gone?.(route.target)
  )
}

/** Router A T4c: not sure, or the sure chat said «не моё» — an HQ chat takes it, no card for the owner. */
export function hqRouterUncertain(card: HqIntake, gone?: (chat: string) => boolean): boolean {
  const route = card.route
  return (
    !!route &&
    !card.pasted &&
    !card.sent &&
    route.how !== 'new-mark' &&
    !route.guessedChat &&
    !route.auto &&
    (!!card.notMine?.length ||
      (!route.sendFirst &&
        !hqRouterWaitsForSend(route) &&
        !hqRouterSure(route) &&
        !inKnownThread(card, gone)))
  )
}

export function hqTriageRequest(draft: HqIntakeDraft, uncertain = false): boolean {
  if (
    (draft.noStart && draft.via) ||
    draft.newMark ||
    draft.pasted ||
    draft.aiVia ||
    draft.taken ||
    draft.sent ||
    draft.waitingReview ||
    draft.deliveryPending ||
    draft.conversationId ||
    (!uncertain && draft.notMine?.length)
  ) {
    return false
  }
  const body = [
    draft.author,
    draft.text,
    draft.permalink,
    draft.source,
    ...(draft.ownerTasks ?? []),
    ...draft.links,
    ...draft.files
  ].join('\n')
  if (redactSecretLike(body) !== body || /[\r\n]/.test(draft.permalink ?? '')) {
    return false
  }
  if (draft.channel === 'clickup') {
    return !!draft.sourceAccount && !!draft.sourceScope && !!draft.permalink
  }
  if (!/^[CDG][A-Z0-9]+$/.test(draft.channel) || !draft.authorSlackId) {
    return false
  }
  if (!draft.via) {
    return true // An explicit work mark.
  }
  const text = draft.text.trim()
  if (uncertain) {
    return !hqDmCloses(text)
  }
  const ask = hqLoopAsk(text)
  return (
    !!draft.directRequest &&
    !hqDmCloses(text) &&
    /\S+\s+\S+/u.test(text) &&
    (ask === 'own' || (ask !== 'quoted' && (hqDmQuestion(text) || hqDmRequest(text))))
  )
}

export function hqTriageCandidate(card: HqIntake, gone?: (chat: string) => boolean): boolean {
  return (
    !!card.route?.scope &&
    ((hqTriageGuess(card.route) && hqTriageRequest(card)) ||
      (hqRouterUncertain(card, gone) && hqTriageRequest(card, true)))
  )
}
