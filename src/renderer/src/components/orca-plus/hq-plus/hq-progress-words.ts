// Custom build (P4): the Mac's words for the shared Progress lines.
import { getIntlLocale } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { headquartersTime } from '../../../../../shared/hq-plus-views/headquarters-copy'
import type { HqProgressWords } from '../../../../../shared/hq-plus-views/hq-progress-words'

/** Takes useTranslate()'s own function: without it the React compiler keeps the first language's words. */
export function hqProgressWords(translate: Translate): HqProgressWords {
  return {
    stages: {
      ask: translate('auto.hqProgress.stageAsk', 'Request'),
      plan: translate('auto.hqProgress.stagePlan', 'Plan'),
      doing: translate('auto.hqProgress.stageDoing', 'Doing'),
      checking: translate('auto.hqProgress.stageChecking', 'Checking'),
      works: translate('auto.hqProgress.stageWorks', 'Works'),
      accepted: translate('auto.hqProgress.stageAccepted', 'Accepted')
    },
    states: {
      passed: translate('auto.hqProgress.passed', 'done'),
      current: translate('auto.hqProgress.current', 'now here'),
      ahead: translate('auto.hqProgress.ahead', 'not started'),
      skipped: translate('auto.hqProgress.skipped', 'no record that it was done'),
      unknown: translate('auto.hqProgress.unknown', 'unknown')
    },
    labels: {
      'read-report': translate('auto.hqProgress.readReport', 'Read the report'),
      'not-finished': translate('auto.hqProgress.notFinished', 'Not finished')
    },
    stalled: translate('auto.hqProgress.stalled', 'No movement'),
    stageUnknown: translate('auto.hqProgress.stageUnknown', 'Stage unknown'),
    closedInPlan: translate('auto.hqProgress.closedInPlan', 'closed in the plan'),
    planSays: (text) => translate('auto.hqProgress.planSays', 'Plan says: {{text}}', { text }),
    stageOf: (stage, place) =>
      translate('auto.hqProgress.stageOf', '{{stage}} · {{place}} of 6', { stage, place }),
    openReport: (title) =>
      translate('auto.hqProgress.openReport', 'Open the report: {{title}}', { title }),
    accepted: (count) => translate('auto.hqProgress.accepted', 'Accepted: {{count}}', { count }),
    unrecorded: (count) =>
      translate('auto.hqProgress.unrecorded', 'Old, no stage recorded: {{count}}', { count }),
    chatsWithoutTask: (count) =>
      translate('auto.hqProgress.chatsWithoutTask', '{{count}} more chats without a task', {
        count,
        defaultValue_one: '{{count}} more chat without a task'
      }),
    lastRecord: (at) =>
      translate('auto.hqProgress.lastRecord', 'Last stage recorded: {{time}}', {
        time: headquartersTime(at, getIntlLocale())
      }),
    noProject: translate('auto.hqProgress.noProject', 'No project'),
    noTitle: translate('auto.hqProgress.noTitle', 'Chat without a name'),
    empty: translate('auto.hqProgress.empty', 'No tasks yet')
  }
}
