import type { HeadquartersCard, HeadquartersSection } from '../../../src/shared/hq-headquarters'
import {
  overviewAge,
  overviewLine,
  overviewStatus,
  type OverviewAskReason,
  type OverviewFilter
} from '../../../src/shared/hq-overview'
import type { Translate } from '../i18n/mobile-i18n'

export function statusName(t: Translate, status: OverviewFilter) {
  switch (status) {
    case 'all':
      return t('headquarters.all', 'All')
    case 'needs':
      return t('headquarters.needs', 'Needs you')
    case 'stopped':
      return t('headquarters.stopped', 'Chat ended')
    case 'waiting':
      return t('headquarters.waiting', 'Waiting')
    case 'going':
      return t('headquarters.going', 'In progress')
    case 'unled':
      return t('headquarters.unled', 'No lead')
    case 'reminder':
      return t('headquarters.reminder', 'Reminder')
    case 'quiet':
      return t('headquarters.quiet', 'Quiet')
  }
}

/** A finished report says so instead of «Quiet». */
export function workStatusName(t: Translate, card: HeadquartersCard) {
  const status = overviewStatus(card)
  return status === 'quiet' && card.result?.phase === 'reported'
    ? t('headquarters.reported', 'Reported')
    : statusName(t, status)
}

export function sectionName(t: Translate, section: HeadquartersSection) {
  switch (section) {
    case 'Feed':
      return t('headquarters.overview', 'Overview')
    case 'Decisions':
      return t('headquarters.decisions', 'Decisions')
    case 'Goals':
      return t('headquarters.goals', 'Goals')
    case 'Projects':
      return t('headquarters.projects', 'Projects')
    case 'Agents':
      return t('headquarters.agents', 'Agents')
  }
}

export function reasonName(t: Translate, reason: OverviewAskReason) {
  switch (reason) {
    case 'decision':
      return t('headquarters.decision', 'Decision needed')
    case 'answer':
      return t('headquarters.answer', 'Unread answer')
    case 'changed':
      return t('headquarters.changed', 'Changed since your decision')
    case 'chat':
      return t('headquarters.chat', 'Chat waiting for your reply')
  }
}

export function shortAge(t: Translate, locale: string, at: number, now: number) {
  const age = overviewAge(at, now, locale)
  if (age === 'now') {
    return t('headquarters.now', 'now')
  }
  const value = age.slice(0, -1)
  if (/^\d+m$/.test(age)) {
    return t('headquarters.minutes', '{{value}}m', { value })
  }
  if (/^\d+h$/.test(age)) {
    return t('headquarters.hours', '{{value}}h', { value })
  }
  if (/^\d+d$/.test(age)) {
    return t('headquarters.days', '{{value}}d', { value })
  }
  return age
}

export function phoneWorkLine(t: Translate, card: HeadquartersCard, title: string) {
  if (card.result?.stale) {
    return t('headquarters.reviewChanges', 'Review changes since the last decision')
  }
  if (card.result?.phase === 'reported') {
    return t('headquarters.checkResult', 'Check the reported evidence')
  }
  if (card.review && !card.next && !card.goal) {
    return t('headquarters.confirmLead', 'Confirm the work and its lead in HQ')
  }
  return overviewLine(card, title)
}
