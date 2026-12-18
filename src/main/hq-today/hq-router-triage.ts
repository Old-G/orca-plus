import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import { hqIsDmNoise } from '../../shared/hq-dm-burst'
import { hqDmQuestion, hqDmRequest } from '../../shared/hq-dm-burst-topic'
import { hqLoopAsk } from '../../shared/hq-open-loop-text'
import type { HqRoute } from '../../shared/hq-router'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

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

export function hqTriageRequest(draft: HqIntakeDraft): boolean {
  if (
    draft.newMark ||
    draft.pasted ||
    draft.aiVia ||
    draft.taken ||
    draft.sent ||
    draft.waitingReview ||
    draft.deliveryPending ||
    draft.conversationId ||
    draft.notMine?.length
  ) {
    return false
  }
  const body = [
    draft.author,
    draft.text,
    draft.permalink,
    draft.source,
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
  const ask = hqLoopAsk(text)
  return (
    !!draft.directRequest &&
    !hqIsDmNoise(text) &&
    /\S+\s+\S+/u.test(text) &&
    (ask === 'own' || (ask !== 'quoted' && (hqDmQuestion(text) || hqDmRequest(text))))
  )
}

export function hqTriageCandidate(card: HqIntake): boolean {
  return !!card.route?.scope && hqTriageGuess(card.route) && hqTriageRequest(card)
}
