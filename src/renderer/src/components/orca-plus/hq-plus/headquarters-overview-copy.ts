// Custom build (headquarters): the Mac's words for the shared Headquarters views.
import { getIntlLocale, translate } from '@/i18n/i18n'
import {
  headquartersTime,
  type HeadquartersWords
} from '../../../../../shared/hq-plus-views/headquarters-copy'
import type { HeadquartersWorkWords } from '../../../../../shared/hq-plus-views/HeadquartersCheckpoint'

export function updateTime(at: number) {
  return headquartersTime(at, getIntlLocale())
}

/** Read while drawing: the language can change under an open screen. */
export function headquartersWords(): HeadquartersWords {
  return {
    locale: getIntlLocale(),
    statuses: {
      all: translate('auto.headquartersOverview.all', 'All'),
      needs: translate('auto.headquartersOverview.needs', 'Needs you'),
      stopped: translate('auto.headquartersOverview.stopped', 'Chat ended'),
      waiting: translate('auto.headquartersOverview.waiting', 'Waiting'),
      going: translate('auto.headquartersOverview.going', 'In progress'),
      unled: translate('auto.headquartersOverview.unled', 'No lead'),
      reminder: translate('auto.headquartersOverview.reminder', 'Reminder'),
      quiet: translate('auto.headquartersOverview.quiet', 'Quiet')
    },
    sections: {
      Feed: translate('auto.headquartersOverview.overview', 'Overview'),
      Decisions: translate('auto.headquartersOverview.decisions', 'Decisions'),
      Goals: translate('auto.headquartersOverview.goals', 'Goals'),
      Projects: translate('auto.headquartersOverview.projects', 'Projects'),
      Agents: translate('auto.headquartersOverview.agents', 'Agents')
    },
    quiet: {
      Reported: translate('auto.headquartersOverview.reportedDone', 'Reported'),
      Verified: translate('auto.headquartersOverview.verified', 'Verified'),
      Declined: translate('auto.headquartersOverview.declined', 'Declined'),
      'Plan closed': translate('auto.headquartersOverview.planClosed', 'Plan closed'),
      'Chat finished': translate('auto.headquartersOverview.chatFinished', 'Chat finished'),
      Inactive: translate('auto.headquartersOverview.inactive', 'Inactive'),
      'Open chat': translate('auto.headquartersOverview.openChat', 'Open chat'),
      'Chat closed': translate('auto.headquartersOverview.chatClosed', 'Chat closed')
    },
    reasons: {
      answer: translate('auto.headquartersOverview.askAnswer', 'Unread answer'),
      changed: translate('auto.headquartersOverview.askChanged', 'Changed since your decision'),
      chat: translate('auto.headquartersOverview.askChat', 'Chat waits for your reply')
    },
    now: translate('auto.headquartersOverview.now', 'now'),
    minutes: (n) => translate('auto.headquartersOverview.minutes', '{{n}}m', { n }),
    hours: (n) => translate('auto.headquartersOverview.hours', '{{n}}h', { n }),
    days: (n) => translate('auto.headquartersOverview.days', '{{n}}d', { n }),
    chatStopped: translate('auto.headquartersOverview.chatStopped', 'Chat stopped'),
    projectLead: translate('auto.headquartersOverview.projectLead', 'Project lead'),
    reviewLead: translate('auto.headquartersOverview.reviewLead', 'Review the lead chat'),
    reviewChat: translate('auto.headquartersOverview.reviewChat', 'Review the chat'),
    reviewChanges: translate(
      'auto.headquartersOverview.reviewChanges',
      'Review changes since the last decision'
    ),
    checkEvidence: translate(
      'auto.headquartersOverview.checkEvidence',
      'Check the reported evidence'
    ),
    confirmLead: translate(
      'auto.headquartersOverview.confirmLead',
      'Confirm the work and its lead in HQ'
    ),
    updates: (provider, n) =>
      translate('auto.headquartersOverview.updates', '{{provider}} · {{n}} thread updates', {
        provider,
        n
      }),
    waitingOn: translate('auto.headquartersOverview.waitingOn', 'Waiting on'),
    draft: translate('auto.headquartersOverview.draft', 'Draft'),
    progress: (steps) =>
      translate(
        'auto.headquartersOverview.progress',
        '{{finished}} of {{total}} steps closed',
        steps
      ),
    total: (n) => translate('auto.headquartersOverview.total', '{{n}} total', { n }),
    noProject: translate('auto.headquartersOverview.noProject', 'No project'),
    filters: translate('auto.headquartersOverview.filters', 'Filter by status'),
    asks: translate('auto.headquartersOverview.asks', 'Needs a decision'),
    allAsks: translate('auto.headquartersOverview.allAsks', 'All'),
    noMatch: translate('auto.headquartersOverview.noMatch', 'No matching work.'),
    noDecisions: translate('auto.headquartersOverview.noDecisions', 'No open decisions.'),
    empty: translate('auto.headquartersOverview.empty', 'No work here yet.'),
    reset: translate('auto.headquartersOverview.reset', 'Show all work'),
    retry: translate('auto.headquartersOverview.retry', 'Retry'),
    search: translate('auto.headquartersOverview.search', 'Search work'),
    searchPlaceholder: translate(
      'auto.headquartersOverview.searchPlaceholder',
      'Find work or project'
    ),
    clearSearch: translate('auto.headquartersOverview.clearSearch', 'Clear search')
  }
}

/** Every line an open work has, on top of the overview's words. */
export function headquartersWorkWords(): HeadquartersWorkWords {
  return {
    ...headquartersWords(),
    origins: {
      lead: translate('auto.headquartersOverview.lead', 'Lead'),
      owner: translate('auto.headquartersOverview.owner', 'Owner'),
      Plan: translate('auto.headquartersOverview.plan', 'Plan'),
      Chat: translate('auto.headquartersOverview.chat', 'Chat')
    },
    planProgress: (steps) =>
      translate(
        'auto.headquartersOverview.planProgress',
        'Plan · {{finished}}/{{total}} steps closed',
        steps
      ),
    measured: translate('auto.headquartersOverview.changed', 'Changed'),
    attempted: (time) =>
      translate('auto.headquartersOverview.attempted', 'Attempted {{time}}', { time }),
    lastRead: (time) =>
      translate('auto.headquartersOverview.lastRead', 'Last read {{time}}', { time }),
    previous: translate('auto.headquartersOverview.previous', 'Previous'),
    goal: translate('auto.headquartersOverview.goal', 'Goal'),
    nextStep: translate('auto.headquartersOverview.nextStep', 'Next step'),
    lastDecision: translate('auto.headquartersOverview.lastDecision', 'Last decision'),
    linkedChat: translate('auto.headquartersOverview.linkedChat', 'Linked chat'),
    leadChat: translate('auto.headquartersOverview.leadChat', 'Lead chat'),
    noLead: translate(
      'auto.headquartersOverview.noLead',
      'No confirmed lead. Check the assignment before passing work.'
    ),
    threadActivity: translate('auto.headquartersOverview.threadActivity', 'Thread activity'),
    awaiting: translate('auto.headquartersOverview.awaiting', 'Waiting'),
    closed: translate('auto.headquartersOverview.closed', 'Closed'),
    notRead: translate('auto.headquartersOverview.notRead', 'No confirmed read'),
    correction: translate('auto.headquartersOverview.correction', 'Correction'),
    answer: translate('auto.headquartersOverview.answer', 'Answer'),
    close: translate('auto.headquartersOverview.close', 'Close')
  }
}
