// Custom build (hq-plus-views): the lines of a Headquarters work. The rules are here, once for the Mac and the
// phone page; the words come in, each side's own translation.
import { leadSummaryText } from '../agent-session/requests/lead-summary-pin'
import {
  ownerNeed,
  workStatus,
  type HeadquartersCard,
  type HeadquartersSection
} from '../hq-headquarters'
import {
  overviewAge,
  overviewLine,
  overviewStatus,
  type OverviewAskReason,
  type OverviewFilter
} from '../hq-overview'

export type HeadquartersWords = {
  /** The language dates are written in. */
  locale: string
  statuses: Record<OverviewFilter, string>
  sections: Record<HeadquartersSection, string>
  /** By `workStatus`; one with no words here shows as it is. */
  quiet: Record<
    | 'Reported'
    | 'Verified'
    | 'Declined'
    | 'Plan closed'
    | 'Chat finished'
    | 'Inactive'
    | 'Open chat'
    | 'Chat closed',
    string
  >
  reasons: Record<Exclude<OverviewAskReason, 'decision'>, string>
  now: string
  minutes: (n: string) => string
  hours: (n: string) => string
  days: (n: string) => string
  chatStopped: string
  projectLead: string
  reviewLead: string
  reviewChat: string
  reviewChanges: string
  checkEvidence: string
  confirmLead: string
  updates: (provider: string, n: number) => string
  waitingOn: string
  draft: string
  progress: (steps: { finished: number; total: number }) => string
  total: (n: number) => string
  noProject: string
  filters: string
  asks: string
  allAsks: string
  noMatch: string
  noDecisions: string
  empty: string
  reset: string
  retry: string
  search: string
  searchPlaceholder: string
  clearSearch: string
}

export function headquartersTime(at: number, locale: string): string {
  return new Date(at).toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function ageLabel(at: number, now: number, words: HeadquartersWords): string {
  const age = overviewAge(at, now, words.locale)
  if (age === 'now') {
    return words.now
  }
  const [, n, unit] = /^(\d+)([mhd])$/.exec(age) ?? []
  if (!n) {
    return age
  }
  return unit === 'm' ? words.minutes(n) : unit === 'h' ? words.hours(n) : words.days(n)
}

export function quietLabel(card: HeadquartersCard, words: HeadquartersWords): string {
  const status = workStatus(card)
  const known: Partial<Record<string, string>> = words.quiet
  return known[status] ?? status
}

export function nextLabel(card: HeadquartersCard, words: HeadquartersWords): string {
  if (card.origin === 'Chat' && !card.plan && card.workId === `chat:${card.lead}`) {
    if (card.next === 'Project lead') {
      return words.projectLead
    }
    if (card.next === 'Open chat') {
      return words.quiet['Open chat']
    }
  }
  return card.next
}

export function decisionTitle(
  card: HeadquartersCard,
  decision: HeadquartersCard['decisions'][number],
  words: HeadquartersWords
): string {
  if (decision.source === 'Chat') {
    return card.plan && decision.id === card.lead ? words.reviewLead : words.reviewChat
  }
  return decision.title
}

export function stoppedLabel(
  stopped: NonNullable<HeadquartersCard['stopped']>,
  words: HeadquartersWords
): string {
  return stopped.closed ? words.quiet['Chat closed'] : words.chatStopped
}

// Only localize generated prompts. A person's message can match the English fallback verbatim.
export function summaryLine(
  card: HeadquartersCard,
  title: string,
  words: HeadquartersWords
): string {
  const line = overviewLine(card, title)
  const status = overviewStatus(card)
  if (status === 'stopped' && card.stopped) {
    return leadSummaryText(card.stopped.text)
  }
  if (!line || status === 'waiting' || status === 'unled') {
    return line
  }
  if (card.result?.stale) {
    return words.reviewChanges
  }
  if (card.result?.phase === 'reported') {
    return words.checkEvidence
  }
  if (card.review && ownerNeed(card) !== 'now') {
    return words.confirmLead
  }
  if (card.decisions.length) {
    return decisionTitle(card, card.decisions[0], words)
  }
  if (card.questions.some((question) => question.pending)) {
    return line
  }
  const recent = card.sources?.find(
    (source) => source.last && source.last >= (card.result?.at ?? 0)
  )
  if (recent) {
    return words.updates(recent.provider, recent.count)
  }
  if (card.next && line === card.next) {
    const next = nextLabel(card, words)
    return status === 'quiet' && next === quietLabel(card, words) ? '' : next
  }
  return line
}
