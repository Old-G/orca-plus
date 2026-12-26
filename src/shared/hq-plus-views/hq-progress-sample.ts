// Custom build (P4): stand-in tasks in every state, for the pictures and the markup test.
import {
  HQ_PROGRESS_STAGES,
  type HqProgress,
  type HqProgressPoint,
  type HqProgressPointState,
  type HqProgressProject,
  type HqProgressTask
} from '../hq-progress'

const AT = Date.UTC(2026, 0, 10, 12)
const LETTERS: Record<string, HqProgressPointState> = {
  p: 'passed',
  c: 'current',
  a: 'ahead',
  s: 'skipped',
  u: 'unknown'
}

/** `line`: a letter for each of the six points, as in `pppcaa`. */
function task(key: string, line: string, more: Partial<HqProgressTask> = {}): HqProgressTask {
  const points = HQ_PROGRESS_STAGES.map((stage, index): HqProgressPoint => {
    const state = LETTERS[line[index]]
    const known = state === 'passed' || state === 'current'
    return {
      stage,
      state,
      chat: known ? { sessionId: `${key}-${stage}`, messageId: null } : null,
      page: null,
      at: known ? AT : null,
      evidence: state === 'current' ? `evidence of ${key}` : null
    }
  })
  const current = points.find((point) => point.state === 'current')?.stage
  return {
    key,
    work: 'plan',
    row: key,
    title: `Task ${key}`,
    caption: null,
    stage: !current || current === 'ask' ? null : current,
    points,
    group: current ? 'going' : 'unknown',
    labels: [],
    stalled: false,
    closedInPlan: false,
    report: null,
    lastAt: current ? AT : null,
    ...more
  }
}

function project(name: string | null, more: Partial<HqProgressProject>): HqProgressProject {
  return {
    key: name?.toLowerCase() ?? '',
    repoId: name?.toLowerCase() ?? null,
    name,
    tasks: [],
    accepted: [],
    unrecorded: [],
    chatsWithoutTask: 0,
    ...more
  }
}

const said = (text: string) => ({ text, source: 'record' as const })

export const hqProgressSample: HqProgress = {
  projects: [
    project('Acme Store', {
      tasks: [
        task('T1', 'ppppca', {
          title: 'Первая линия читает все источники',
          caption: said('Включено 10.01 в 12:16. Есть отчёт'),
          labels: ['read-report'],
          group: 'owner',
          report: 'runs/acme/report-T1.md'
        }),
        task('T2', 'pppcaa', {
          title: 'Поиск с полным чтением',
          caption: said('Ждём замер на утечки, до него не включаем')
        }),
        task('T3', 'ppscaa', {
          title: 'Выгрузки по просьбе из чата',
          caption: said('Замер: верно 23 из 36, было 2. Осталось влить и включить'),
          group: 'stuck',
          stalled: true
        })
      ],
      accepted: [task('T4', 'pppppc', { title: 'Кнопка «Повторить»', group: 'accepted' })]
    }),
    project('Support Bot', {
      tasks: [
        task('T5', 'pppcaa', {
          title: 'Распознавать повреждённый товар по смыслу',
          caption: said('Верно 67 из 71, порог не взят. Влито выключенным'),
          labels: ['not-finished'],
          group: 'stuck'
        })
      ],
      unrecorded: [
        task('T6', 'uuuuuu', { title: 'Старая задача', closedInPlan: true }),
        task('T7', 'uuuuuu', { title: 'Ещё одна старая задача', closedInPlan: true })
      ]
    }),
    project('Docs', {
      tasks: [
        task('T8', 'ppppca', {
          title: 'Бот не теряет ответы',
          caption: said('Работает, но осталась проба на втором складе. Есть отчёт'),
          labels: ['read-report', 'not-finished'],
          group: 'owner',
          report: 'runs/docs/report-T8.md'
        }),
        task('T9', 'uuuuuu', {
          title:
            'Бот заполняет поле https://example.com/a/very/long/link/that/never/breaks/anywhere',
          caption: { text: 'идёт, ждёт ответа Ann', source: 'plan' }
        })
      ]
    }),
    project(null, { tasks: [task('chat:1', 'pcaaaa', { title: null, work: 'chat:1', row: '' })] })
  ],
  chatsWithoutTask: 14,
  lastAt: AT
}
