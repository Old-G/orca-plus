import { describe, expect, it } from 'vitest'
import type { HqProgressTask, HqProgressWork } from './hq-progress'
import { buildHqProgress } from './hq-progress-build'
import { hqKnownProject, hqProjectNames } from './hq-progress-project'
import type { PulseWorkTask } from './hq-work-plan'
import type { HqWorkStage, HqWorkStageRecord, HqWorkStageState } from './hq-work-stage'

const DAY = 86_400_000
const NOW = 1_800_000_000_000
const LEAD = 'lead'
const WORKER = 'worker'

type Written = Partial<HqWorkStageRecord> & { stage: HqWorkStage }

let id = 0
/** What `hq.workStages` returns for these records, written in this order. */
function recorded(work: string, task: string, written: Written[]): HqWorkStageState {
  const all = written.map((entry): HqWorkStageRecord => {
    id += 1
    return {
      id,
      work,
      task,
      by: entry.stage === 'accepted' ? 'owner' : 'agent',
      sessionId: WORKER,
      at: NOW - DAY,
      evidence: entry.stage === 'works' ? 'opened the live page' : null,
      partial: null,
      report: null,
      ask: null,
      note: null,
      ...entry
    }
  })
  const last = new Map<HqWorkStage, HqWorkStageRecord>()
  for (const record of all) {
    last.delete(record.stage)
    last.set(record.stage, record)
  }
  return {
    work,
    task,
    current: all.at(-1)!,
    stages: [...last.values()],
    report: all.findLast((record) => record.report)?.report ?? null,
    ask: all.findLast((record) => record.ask)?.ask ?? null
  }
}

const row = (over: Partial<PulseWorkTask> = {}): PulseWorkTask => ({
  id: 'T1',
  task: 'Ship **it**',
  project: 'acme-api',
  sessionId: WORKER,
  status: 'in progress',
  done: false,
  ...over
})

const plan = (
  key: string,
  tasks: PulseWorkTask[],
  over: Partial<HqProgressWork> = {}
): HqProgressWork => ({
  key,
  planPath: `runs/${key}.md`,
  state: 'going',
  stateWhy: '',
  chats: [LEAD],
  leads: [LEAD],
  tasks,
  ...over
})

const PROJECTS = ['acme-api', 'web', 'hq'].map((name) => ({
  id: name,
  displayName: name,
  path: `/repos/${name}`
}))

const build = (
  works: HqProgressWork[],
  stages: HqWorkStageState[] = [],
  chats: Parameters<typeof buildHqProgress>[0]['chats'] = []
) => buildHqProgress({ works, stages, chats, projects: PROJECTS, now: NOW })

const MARK = { passed: '●', current: '◉', ahead: '○', skipped: '-', unknown: '?' }
const line = (task: HqProgressTask) => task.points.map((point) => MARK[point.state]).join('')

const one = (stages: Written[], over: Partial<PulseWorkTask> = {}): HqProgressTask => {
  const { projects } = build([plan('p', [row(over)])], [recorded('p', 'T1', stages)])
  return [...projects[0].tasks, ...projects[0].accepted, ...projects[0].unrecorded][0]
}

// The survey's 20 real plans: is the row DONE in the plan, and the stage a person found by reading it
// (null: the work was dropped or moved to another plan, so no stage is right).
const SURVEY: [done: boolean, truth: HqWorkStage | null, line: string][] = [
  [false, 'checking', '?●-◉○○'],
  [false, 'plan', '?◉○○○○'],
  [false, null, '??????'],
  [false, 'doing', '?●◉○○○'],
  [true, 'checking', '?●-◉○○'],
  [false, 'checking', '?●-◉○○'],
  [false, 'checking', '?●-◉○○'],
  [true, 'works', '?●--◉○'],
  [false, null, '??????'],
  [false, 'checking', '?●-◉○○'],
  [true, 'doing', '?●◉○○○'],
  [true, 'works', '?●--◉○'],
  [true, 'works', '?●--◉○'],
  [true, 'checking', '?●-◉○○'],
  [true, 'works', '?●--◉○'],
  [false, 'checking', '?●-◉○○'],
  [true, 'doing', '?●◉○○○'],
  [true, 'works', '?●--◉○'],
  [true, 'works', '?●--◉○'],
  [true, 'works', '?●--◉○']
]

describe('buildHqProgress', () => {
  it('paints no stage of the surveyed plans without a record, and exactly the recorded one with it', () => {
    expect(SURVEY).toHaveLength(20)
    SURVEY.forEach(([done, truth, expected], index) => {
      const key = `p${index}`
      const works = [
        plan(key, [row({ done, status: done ? 'DONE' : 'x' })], { state: done ? 'done' : 'going' })
      ]
      const silent = build(works).projects[0]
      const [grey] = done ? silent.unrecorded : silent.tasks
      expect([grey.stage, line(grey), grey.group]).toEqual([null, '??????', 'unknown'])
      if (truth) {
        const [task] = build(works, [recorded(key, 'T1', [{ stage: truth }])]).projects[0].tasks
        expect([task.stage, line(task)]).toEqual([truth, expected])
      }
    })
  })

  it('does not count a check made before the work was reopened', () => {
    const doing = { stage: 'doing' } as const
    const checking = { stage: 'checking' } as const
    const works = { stage: 'works' } as const
    expect(line(one([doing, checking, doing]))).toBe('?●◉○○○')
    expect(line(one([doing, checking, doing, works]))).toBe('?●●-◉○')
    expect(line(one([doing, checking, doing, checking, works]))).toBe('?●●●◉○')
  })

  it('opens the recorded chat; the row chat when the Lead wrote «doing»; the plan file unrecorded', () => {
    const task = one([
      { stage: 'doing', sessionId: LEAD, ask: 'owner-chat#m7' },
      { stage: 'checking', sessionId: 'reviewer' },
      { stage: 'works', sessionId: LEAD }
    ])
    expect(task.points.map((point) => point.chat?.sessionId ?? point.page)).toEqual([
      'owner-chat',
      'runs/p.md',
      WORKER,
      'reviewer',
      LEAD,
      null
    ])
    expect(task.points[0]).toMatchObject({ state: 'passed', chat: { messageId: 'm7' } })
    expect(one([{ stage: 'doing', sessionId: 'first' }]).points[2].chat?.sessionId).toBe('first')
  })

  it('asks to read a report until it is accepted, and again only for a new one', () => {
    const works = { stage: 'works', report: 'runs/r.md' } as const
    const again: Written[] = [works, { stage: 'accepted' }, { stage: 'doing' }]
    expect(one([works]).labels).toEqual(['read-report'])
    expect(one([{ ...works, partial: 'phone left' }]).labels).toEqual([
      'read-report',
      'not-finished'
    ])
    expect(one([{ stage: 'checking', report: 'runs/r.md' }]).labels).toEqual([])
    expect(one([works, { stage: 'accepted' }])).toMatchObject({ labels: [], group: 'accepted' })
    expect(one([...again, { stage: 'works' }]).labels).toEqual([])
    expect(one([...again, { ...works, report: 'runs/r2.md' }]).labels).toEqual(['read-report'])
  })

  it('a week without a record stands, unless the report waits for the owner', () => {
    const at = NOW - 7 * DAY
    expect(one([{ stage: 'doing', at }])).toMatchObject({ stalled: true, group: 'stuck' })
    expect(one([{ stage: 'doing', at: at + 1 }]).stalled).toBe(false)
    expect(one([{ stage: 'works', report: 'r.md', at }])).toMatchObject({
      stalled: false,
      group: 'owner'
    })
    const week = plan('w', [row()], { state: 'done', stateWhy: '7 дней без движения' })
    expect(build([week]).projects[0].unrecorded[0]).toMatchObject({ stalled: true, stage: null })
  })

  it('puts what waits for the owner and what is stuck first', () => {
    const rows = ['A', 'B', 'C', 'D', 'E'].map((name) => row({ id: name }))
    const stages = [
      recorded('p', 'B', [{ stage: 'doing' }]),
      recorded('p', 'C', [{ stage: 'checking', partial: 'the threshold' }]),
      recorded('p', 'D', [{ stage: 'works', report: 'r.md' }]),
      recorded('p', 'E', [{ stage: 'works' }, { stage: 'accepted' }])
    ]
    const other = plan('q', [row({ id: 'Z', project: 'web' })])
    const { projects } = build([other, plan('p', rows)], stages)
    expect(projects.map((project) => project.name)).toEqual(['acme-api', 'web'])
    expect(projects[0].tasks.map((task) => task.row)).toEqual(['D', 'C', 'B', 'A'])
    expect(projects[0].accepted.map((task) => task.row)).toEqual(['E'])
  })

  it('keeps every record: a chat without a plan, a row the plan lost, a row id with a ticket', () => {
    const { projects } = build(
      [plan('p', [row({ id: 'T1 (DEV-1)' })])],
      [
        recorded('chat:solo', '', [{ stage: 'doing', sessionId: 'solo' }]),
        recorded('p', 'T1', [{ stage: 'doing', at: NOW - 2 * DAY }]),
        recorded('p', 'T9', [{ stage: 'checking', sessionId: 'gone' }])
      ],
      [{ sessionId: 'solo-2', project: 'Acme_API', title: 'Fix login', continues: ['solo'] }]
    )
    const tasks = projects.flatMap((project) =>
      project.tasks.map((task) => [project.name, task.key, task.title, line(task)])
    )
    expect(tasks).toEqual([
      ['acme-api', 'chat:solo', 'Fix login', '?-◉○○○'],
      ['acme-api', 'p:T1 (DEV-1)', 'Ship it', '?●◉○○○'],
      [null, 'p:T9', 'T9', '?--◉○○']
    ])
  })

  it('counts only chats no task, plan or record knows, a successor included', () => {
    const chat = (sessionId: string, project: string, continues: string[] = []) => ({
      sessionId,
      project,
      title: null,
      continues
    })
    const progress = build(
      [plan('p', [row()])],
      [recorded('chat:solo', '', [{ stage: 'doing', sessionId: 'solo' }])],
      [
        chat(LEAD, 'hq'),
        chat(WORKER, 'acme-api'),
        chat('solo-2', 'acme-api', ['solo']),
        chat('loose', 'ACME_api'),
        chat('elsewhere', 'web')
      ]
    )
    expect(progress.chatsWithoutTask).toBe(2)
    expect(progress.projects.map((project) => project.chatsWithoutTask)).toEqual([1])
    expect(progress.lastAt).toBe(NOW - DAY)
  })

  it('groups a task only under a project Orca has, and loses none', () => {
    const cells = [
      'web/sub',
      'web/acme-api',
      'HQ (read)',
      'tracker, `Acme_API` + web',
      'infrastructure',
      'T8',
      null
    ]
    const tasks = cells.map((project, index) => row({ id: `T${index}`, project }))
    tasks.push(row({ id: 'C1', project: 'all', chatProject: 'web' }))
    tasks.push(row({ id: 'C2', project: 'all', chatProject: 'scratch folder' }))
    const groups = build([plan('p', tasks)]).projects.map((group) => [
      group.name,
      group.tasks.map((task) => task.row).toSorted()
    ])
    expect(groups.toSorted()).toEqual(
      [
        ['acme-api', ['T1', 'T3']],
        ['hq', ['T2']],
        ['web', ['C1', 'T0']],
        [null, ['C2', 'T4', 'T5', 'T6']]
      ].toSorted()
    )
  })
})

it('reads a cell as a folder before a display name that spells the same', () => {
  const names = hqProjectNames([
    { id: 'billing', displayName: 'Payments API', path: '/repos/billing' },
    { id: 'payments', displayName: 'Payments Backend', path: '/repos/payments-api' }
  ])
  expect(hqKnownProject('payments-api', names)?.repoId).toBe('payments')
  expect(hqKnownProject('Payments Backend', names)?.repoId).toBe('payments')
})
