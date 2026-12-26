// Custom build (P4): the phone's words for the shared Progress lines, the same as the Mac's.
import { headquartersTime } from '../../../src/shared/hq-plus-views/headquarters-copy'
import type {
  HqProgressDoneWords,
  HqProgressWords
} from '../../../src/shared/hq-plus-views/hq-progress-words'

// Its own type: the desktop's tests read this file without the phone's catalogs.
type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

/** Read while drawing: the language can change under an open screen. */
export function hqProgressWords(t: Translate, locale: string): HqProgressWords {
  return {
    stages: {
      ask: t('hqProgress.stageAsk', 'Request'),
      plan: t('hqProgress.stagePlan', 'Plan'),
      doing: t('hqProgress.stageDoing', 'Doing'),
      checking: t('hqProgress.stageChecking', 'Checking'),
      works: t('hqProgress.stageWorks', 'Works'),
      accepted: t('hqProgress.stageAccepted', 'Accepted')
    },
    states: {
      passed: t('hqProgress.passed', 'done'),
      current: t('hqProgress.current', 'now here'),
      ahead: t('hqProgress.ahead', 'not started'),
      skipped: t('hqProgress.skipped', 'no record that it was done'),
      unknown: t('hqProgress.unknown', 'unknown')
    },
    labels: {
      'read-report': t('hqProgress.readReport', 'Read the report'),
      'not-finished': t('hqProgress.notFinished', 'Not finished')
    },
    stalled: t('hqProgress.stalled', 'No movement'),
    stageUnknown: t('hqProgress.stageUnknown', 'Stage unknown'),
    closedInPlan: t('hqProgress.closedInPlan', 'closed in the plan'),
    planSays: (text) => t('hqProgress.planSays', 'Plan says: {{text}}', { text }),
    stageOf: (stage, place) =>
      t('hqProgress.stageOf', '{{stage}} · {{place}} of 6', { stage, place }),
    openReport: (title) => t('hqProgress.openReport', 'Open the report: {{title}}', { title }),
    accepted: (count) => t('hqProgress.accepted', 'Accepted: {{count}}', { count }),
    unrecorded: (count) =>
      t('hqProgress.unrecorded', 'Old, no stage recorded: {{count}}', { count }),
    chatsWithoutTask: (count) =>
      t('hqProgress.chatsWithoutTask', '{{count}} more chats without a task', {
        count,
        defaultValue_one: '{{count}} more chat without a task'
      }),
    lastRecord: (at) =>
      t('hqProgress.lastRecord', 'Last stage recorded: {{time}}', {
        time: headquartersTime(at, locale)
      }),
    noTitle: t('hqProgress.noTitle', 'Chat without a name'),
    empty: t('hqProgress.empty', 'No project has tasks in progress')
  }
}

export function hqProgressDoneWords(t: Translate, locale: string): HqProgressDoneWords {
  return {
    done: t('hqProgress.done', 'Done'),
    doneOf: (title) => t('hqProgress.doneOf', 'Done, take off the screen: {{title}}', { title }),
    doneAll: (count) =>
      t('hqProgress.doneAll', 'Done for every task of this line: {{count}}', {
        count
      }),
    chats: t('hqProgress.modeChats', 'Chats'),
    closed: (plan, count) =>
      t('hqProgress.closed', '{{plan}} · Closed, waits for your Done: {{count}}', {
        plan,
        count
      }),
    giveBack: t('hqProgress.giveBack', 'Return'),
    giveBackOf: (title) => t('hqProgress.giveBackOf', 'Return to Progress: {{title}}', { title }),
    giveBackAll: (count) => t('hqProgress.giveBackAll', 'Return all: {{count}}', { count }),
    acceptedAt: (name, at) =>
      t('hqProgress.acceptedAt', '{{name}} · Done {{time}}', {
        name,
        time: headquartersTime(at, locale)
      })
  }
}
