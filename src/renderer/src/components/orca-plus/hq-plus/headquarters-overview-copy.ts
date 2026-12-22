// Custom build (headquarters)
import { getIntlLocale, translate } from '@/i18n/i18n'
import { ownerNeed, workStatus, type HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { overviewAge, overviewLine, overviewStatus } from '../../../../../shared/hq-overview'

export function updateTime(at: number) {
  return new Date(at).toLocaleString(getIntlLocale(), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function ageLabel(at: number, now: number) {
  const age = overviewAge(at, now, getIntlLocale())
  if (age === 'now') {
    return translate('auto.headquartersOverview.now', 'now')
  }
  const unit = /^(\d+)([mhd])$/.exec(age)
  if (!unit) {
    return age
  }
  const n = unit[1]
  switch (unit[2]) {
    case 'm':
      return translate('auto.headquartersOverview.minutes', '{{n}}m', { n })
    case 'h':
      return translate('auto.headquartersOverview.hours', '{{n}}h', { n })
    default:
      return translate('auto.headquartersOverview.days', '{{n}}d', { n })
  }
}

export function quietLabel(card: HeadquartersCard) {
  const label = workStatus(card)
  switch (label) {
    case 'Reported':
      return translate('auto.headquartersOverview.reportedDone', 'Reported')
    case 'Verified':
      return translate('auto.headquartersOverview.verified', 'Verified')
    case 'Declined':
      return translate('auto.headquartersOverview.declined', 'Declined')
    case 'Plan closed':
      return translate('auto.headquartersOverview.planClosed', 'Plan closed')
    case 'Chat finished':
      return translate('auto.headquartersOverview.chatFinished', 'Chat finished')
    case 'Inactive':
      return translate('auto.headquartersOverview.inactive', 'Inactive')
    case 'Open chat':
      return translate('auto.headquartersOverview.openChat', 'Open chat')
    case 'Chat closed':
      return translate('auto.headquartersOverview.chatClosed', 'Chat closed')
    default:
      return label
  }
}

export function nextLabel(card: HeadquartersCard) {
  if (card.origin === 'Chat' && !card.plan && card.workId === `chat:${card.lead}`) {
    if (card.next === 'Project lead') {
      return translate('auto.headquartersOverview.projectLead', 'Project lead')
    }
    if (card.next === 'Open chat') {
      return translate('auto.headquartersOverview.openChat', 'Open chat')
    }
  }
  return card.next
}

export function decisionTitle(
  card: HeadquartersCard,
  decision: HeadquartersCard['decisions'][number]
) {
  if (decision.source === 'Chat') {
    return card.plan && decision.id === card.lead
      ? translate('auto.headquartersOverview.reviewLead', 'Review the lead chat')
      : translate('auto.headquartersOverview.reviewChat', 'Review the chat')
  }
  return decision.title
}

export function stoppedLabel(stopped: NonNullable<HeadquartersCard['stopped']>) {
  if (stopped.closed) {
    return translate('auto.headquartersOverview.chatClosed', 'Chat closed')
  }
  return stopped.silent
    ? translate('auto.headquartersOverview.chatSilent', 'Chat silent')
    : translate('auto.headquartersOverview.chatStopped', 'Chat stopped')
}

/** What the chat last said; a silent one has said nothing of this turn yet. */
export function stoppedLine(stopped: NonNullable<HeadquartersCard['stopped']>) {
  return stopped.silent
    ? translate(
        'auto.headquartersOverview.silentTurn',
        'No activity for 30 minutes, the turn is not finished'
      )
    : stopped.text
}

// Only localize generated prompts. A person's message can match the English fallback verbatim.
export function summaryLine(card: HeadquartersCard, title: string) {
  const line = overviewLine(card, title)
  const status = overviewStatus(card)
  if (status === 'stopped' && card.stopped) {
    return stoppedLine(card.stopped)
  }
  if (!line || status === 'waiting' || status === 'unled') {
    return line
  }
  if (card.result?.stale) {
    return translate(
      'auto.headquartersOverview.reviewChanges',
      'Review changes since the last decision'
    )
  }
  if (card.result?.phase === 'reported') {
    return translate('auto.headquartersOverview.checkEvidence', 'Check the reported evidence')
  }
  if (card.review && ownerNeed(card) !== 'now') {
    return translate('auto.headquartersOverview.confirmLead', 'Confirm the work and its lead in HQ')
  }
  if (card.decisions.length) {
    return decisionTitle(card, card.decisions[0])
  }
  if (card.questions.some((question) => question.pending)) {
    return line
  }
  const recent = card.sources?.find(
    (source) => source.last && source.last >= (card.result?.at ?? 0)
  )
  if (recent) {
    return translate('auto.headquartersOverview.updates', '{{provider}} · {{n}} thread updates', {
      provider: recent.provider,
      n: recent.count
    })
  }
  if (card.next && line === card.next) {
    const next = nextLabel(card)
    return status === 'quiet' && next === quietLabel(card) ? '' : next
  }
  return line
}
