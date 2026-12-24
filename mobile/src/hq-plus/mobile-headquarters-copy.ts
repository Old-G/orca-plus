// Custom build (phone-hq): the phone's words for the shared Headquarters views, the same as the Mac's.
import type { HeadquartersWords } from '../../../src/shared/hq-plus-views/headquarters-copy'

// Its own type: the desktop's parity test reads this file without the phone's catalogs.
type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

export function headquartersWords(t: Translate, locale: string): HeadquartersWords {
  return {
    locale,
    statuses: {
      all: t('headquarters.all', 'All'),
      needs: t('headquarters.needs', 'Needs you'),
      stopped: t('headquarters.stopped', 'Chat ended'),
      waiting: t('headquarters.waiting', 'Waiting'),
      going: t('headquarters.going', 'In progress'),
      unled: t('headquarters.unled', 'No lead'),
      reminder: t('headquarters.reminder', 'Reminder'),
      quiet: t('headquarters.quiet', 'Quiet')
    },
    sections: {
      Feed: t('headquarters.overview', 'Overview'),
      Decisions: t('headquarters.decisions', 'Decisions'),
      Goals: t('headquarters.goals', 'Goals'),
      Projects: t('headquarters.projects', 'Projects'),
      Agents: t('headquarters.agents', 'Agents')
    },
    quiet: {
      Reported: t('headquarters.reported', 'Reported'),
      Verified: t('headquarters.verified', 'Verified'),
      Declined: t('headquarters.declined', 'Declined'),
      'Plan closed': t('headquarters.planClosed', 'Plan closed'),
      'Chat finished': t('headquarters.chatFinished', 'Chat finished'),
      Inactive: t('headquarters.inactive', 'Inactive'),
      'Open chat': t('headquarters.openChat', 'Open chat'),
      'Chat closed': t('headquarters.chatClosed', 'Chat closed')
    },
    reasons: {
      answer: t('headquarters.answer', 'Unread answer'),
      changed: t('headquarters.changed', 'Changed since your decision'),
      chat: t('headquarters.chat', 'Chat waits for your reply')
    },
    now: t('headquarters.now', 'now'),
    minutes: (n) => t('headquarters.minutes', '{{n}}m', { n }),
    hours: (n) => t('headquarters.hours', '{{n}}h', { n }),
    days: (n) => t('headquarters.days', '{{n}}d', { n }),
    chatStopped: t('headquarters.chatStopped', 'Chat stopped'),
    projectLead: t('headquarters.projectLead', 'Project lead'),
    reviewLead: t('headquarters.reviewLead', 'Review the lead chat'),
    reviewChat: t('headquarters.reviewChat', 'Review the chat'),
    reviewChanges: t('headquarters.reviewChanges', 'Review changes since the last decision'),
    checkEvidence: t('headquarters.checkResult', 'Check the reported evidence'),
    confirmLead: t('headquarters.confirmLead', 'Confirm the work and its lead in HQ'),
    updates: (provider, n) =>
      t('headquarters.threadUpdates', '{{provider}} · {{n}} thread updates', {
        provider,
        n
      }),
    waitingOn: t('headquarters.waitingOn', 'Waiting on'),
    draft: t('headquarters.draft', 'Draft'),
    progress: (steps) =>
      t('headquarters.progress', '{{finished}} of {{total}} steps closed', steps),
    total: (n) => t('headquarters.worksTotal', '{{n}} total', { n }),
    noProject: t('headquarters.noProject', 'No project'),
    filters: t('headquarters.filters', 'Filter by status'),
    asks: t('headquarters.askTitle', 'Needs a decision'),
    allAsks: t('headquarters.all', 'All'),
    noMatch: t('headquarters.noMatches', 'No matching work.'),
    noDecisions: t('headquarters.noDecisions', 'No open decisions.'),
    empty: t('headquarters.empty', 'No work here yet.'),
    reset: t('headquarters.showAll', 'Show all work'),
    retry: t('headquarters.retry', 'Retry'),
    search: t('headquarters.searchLabel', 'Search work'),
    searchPlaceholder: t('headquarters.search', 'Find work or project'),
    clearSearch: t('headquarters.clear', 'Clear search')
  }
}
