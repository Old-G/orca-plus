import { HQ_WORK_STANDS } from '../../../../../shared/hq-work-plan'
import { expect, it } from 'vitest'
import type {
  HqProgressFacts,
  HqProgressState,
  HqProgressWork
} from '../../../../../shared/hq-progress'
import { ogWorkProjects } from './og-plus-work'

const shop = { id: 'shop', displayName: 'Store', path: '/repo/shop' }
const catalog = {
  repos: [shop],
  room: 'retail',
  spaces: [{ slug: 'retail', repoIds: ['shop'], projects: ['shop'] }],
  pages: [{ repoId: 'shop', slug: 'shop' }]
}
function plan(key: string, project: string | null = 'shop'): HqProgressWork {
  return {
    key,
    title: key,
    planPath: '/repo/shop/runs/work.md',
    chats: [],
    leads: [],
    state: 'going',
    stateWhy: '',
    tasks: [
      { id: 'T1', task: 'Inventory', project, status: 'To verify', sessionId: null, done: false }
    ]
  }
}
function record(
  work: string,
  id: number,
  stage: HqProgressState['current']['stage'],
  partial: string | null = null
): HqProgressState {
  const report = stage === 'works' ? 'summary' : null
  const current = {
    work,
    task: 'T1',
    id,
    stage,
    partial,
    note: null,
    report,
    ask: null,
    sessionId: null,
    by: 'agent' as const,
    at: id,
    evidence: report ? 'Counts match' : null
  }
  return { work, task: 'T1', current, stages: [current], report, ask: null }
}
const facts: HqProgressFacts = {
  works: [plan('inventory')],
  tasks: [record('inventory', 1, 'doing')]
}
it('rejects an ambiguous project instead of falling back to the plan folder or the last repo', () => {
  const twin = { ...shop, id: 'twin', path: '/other/shop' }
  expect(ogWorkProjects({ ...catalog, room: null, repos: [shop, twin] }, facts, 10)).toEqual([])
  for (const project of [null, 'missing', 'shop, other']) {
    expect(
      ogWorkProjects(
        { ...catalog, room: null },
        { ...facts, works: [plan('inventory', project)] },
        10
      )
    ).toEqual([])
  }
})
it('drops the old room and remote catalog even when the repo id matches', () => {
  expect(ogWorkProjects({ ...catalog, room: 'other' }, facts, 10)).toEqual([])
  expect(ogWorkProjects({ ...catalog, spaces: [] }, facts, 10)).toEqual([])
  expect(
    ogWorkProjects(
      { ...catalog, repos: [{ ...shop, executionHostId: 'runtime:remote' }] },
      facts,
      10
    )
  ).toEqual([])
  expect(
    ogWorkProjects({ ...catalog, repos: [shop, { ...shop, connectionId: 'ssh' }] }, facts, 10)
  ).toEqual([])
})
it('keeps distinct chatless works, removes accepted rows, and never carries old proof after a step back', () => {
  const back = record('inventory', 8, 'doing', 'Recheck quantities')
  back.stages.unshift(record('inventory', 1, 'works').current)
  const [project] = ogWorkProjects(
    catalog,
    {
      works: [
        plan('inventory'),
        plan('shipping'),
        plan('pricing'),
        plan('returns'),
        { ...plan('dropped'), state: 'done' }
      ],
      tasks: [back, record('shipping', 2, 'works'), record('pricing', 3, 'accepted')]
    },
    10
  )
  expect(project.works?.map((work) => work.key)).toEqual(['shipping', 'inventory', 'returns'])
  expect(project.works?.[0].steps[0].evidence).toBe('Counts match')
  expect(project.works?.[1].steps[0]).toMatchObject({
    stage: 'doing',
    partial: 'Recheck quantities',
    evidence: null
  })
  expect(project.works?.[2].steps[0].stage).toBeNull()
})

it('keeps a live owner report even without a chat and excludes its closed and unnamed neighbours', () => {
  const live = plan('stock')
  const closed = plan('archived')
  closed.tasks[0].done = true
  const empty = plan('unnamed')
  empty.tasks[0].task = ''
  const [result] = ogWorkProjects(
    catalog,
    {
      works: [live, closed, empty],
      tasks: [
        record('stock', 1, 'works'),
        record('archived', 2, 'works'),
        record('unnamed', 3, 'works')
      ]
    },
    10
  )
  expect(result.works?.map((work) => [work.key, work.steps[0].group])).toEqual([['stock', 'owner']])
})

it('isolates rows in a shared plan and keeps a second local task under its original work', () => {
  const work = plan('inventory')
  const other = { id: 'billing', displayName: 'Billing', path: '/repo/billing' }
  work.tasks.push(
    { ...work.tasks[0], id: 'T2', task: 'Check total' },
    { ...work.tasks[0], id: 'T3', task: 'Other room', project: 'billing' }
  )
  const rows = ogWorkProjects({ ...catalog, repos: [shop, other] }, { ...facts, works: [work] }, 10)
  expect(rows.map((row) => row.works?.map((item) => item.steps.map((step) => step.title)))).toEqual(
    [[['Inventory', 'Check total']]]
  )
})

it('uses the unique HQ slug even when the repository folder has another name', () => {
  const renamed = { ...shop, path: '/repo/catalog' }
  const rows = ogWorkProjects({ ...catalog, repos: [renamed] }, facts, 10)
  expect(rows.map((row) => row.id)).toEqual(['shop'])
})

it('keeps pending decisions separate when the plan and chat have closed', () => {
  const archived = plan('archived')
  archived.state = 'done'
  archived.tasks[0].done = true
  const chat = {
    first: 'order',
    last: 'order',
    chats: ['order'],
    repoId: 'shop',
    title: 'Export',
    project: 'shop',
    planned: false,
    closed: true
  }
  const closed = record('chat:order', 2, 'works')
  closed.task = closed.current.task = ''
  const [pending] = ogWorkProjects(
    catalog,
    { works: [archived], tasks: [record('archived', 1, 'works'), closed], chats: [chat] },
    10
  )
  expect(pending?.reviews?.map((row) => row.title)).toEqual(['Export', 'Inventory'])
  expect(pending.works).toEqual([])
  expect(
    ogWorkProjects(catalog, { works: [archived], tasks: [record('archived', 3, 'accepted')] }, 10)
  ).toEqual([])
})

it('recognizes a single annotated project but rejects a second project in the same cell', () => {
  const other = { id: 'billing', displayName: 'Billing', path: '/repo/billing' }
  const read = (name: string) =>
    ogWorkProjects(
      { ...catalog, room: null, repos: [shop, other] },
      { works: [plan('stock', name)], tasks: [record('stock', 1, 'works')] },
      10
    )
  expect(read('Shop (read)')[0]?.works?.[0].steps[0].group).toBe('owner')
  expect(read('`shop`/exports')).toHaveLength(1)
  expect(read('shop (billing)')).toEqual([])
  expect(read('shop/billing')).toEqual([])
  expect(read('shop + billing')).toEqual([])
})

it('retains owner decisions by work and repo identity without an open plan path or owner chat', () => {
  const old = { ...plan('prior'), workId: 'first', pathTaken: true as const }
  const reported = { ...record('prior', 1, 'works'), workId: 'first' }
  const helper = { ...record('chat:helper', 2, 'works'), chatRepoId: 'shop' }
  helper.task = helper.current.task = ''
  const [row] = ogWorkProjects(catalog, { works: [old], tasks: [reported, helper] }, 10)
  expect(row?.reviews?.map((review) => review.evidence)).toEqual(['Counts match', 'Counts match'])
  expect(row.works).toEqual([])
  expect(
    ogWorkProjects(catalog, { works: [{ ...old, workId: 'replacement' }], tasks: [reported] }, 10)
  ).toEqual([])
})

it('handles notes and an assigned chat as project evidence while excluding conflicting claims', () => {
  const read = (cell: string) => {
    const work = plan('stock', cell)
    work.tasks[0].chatProject = 'shop'
    return ogWorkProjects(catalog, { works: [work], tasks: [record('stock', 1, 'works')] }, 10)
  }
  expect(read('shop (read, verify only)')).toHaveLength(1)
  expect(read('all')).toHaveLength(1)
  expect(read('shop + another')).toEqual([])
})

it('preserves a stalled check with a remaining step without showing dormant plans as open', () => {
  const idle = { ...plan('quiet'), state: 'done' as const, stateWhy: HQ_WORK_STANDS }
  const rows = ogWorkProjects(
    catalog,
    { works: [idle], tasks: [record('quiet', 1, 'checking', 'Compare totals')] },
    8 * 86400000
  )
  expect(rows[0]?.works?.[0].steps[0]).toMatchObject({ group: 'stuck', partial: 'Compare totals' })
  expect(ogWorkProjects(catalog, { works: [idle], tasks: [] }, 8 * 86400000)).toEqual([])
})

it('uses explicit room ownership ahead of an alias in a different room', () => {
  const spaces = [...catalog.spaces, { slug: 'another', repoIds: [], projects: ['shop'] }]
  const scope = { ...catalog, pages: [], spaces }
  expect(ogWorkProjects(scope, facts, 10)).toHaveLength(1)
  expect(ogWorkProjects({ ...scope, room: 'another' }, facts, 10)).toEqual([])
})

it('never exposes helper proof under a conflicting host or a second explicit room', () => {
  const helper = { ...record('chat:helper', 9, 'works'), chatRepoId: 'remote', chatProject: 'shop' }
  helper.task = helper.current.task = ''
  expect(
    ogWorkProjects(
      {
        ...catalog,
        repos: [
          shop,
          {
            ...shop,
            id: 'remote',
            displayName: 'Remote',
            path: '/repo/remote',
            connectionId: 'ssh'
          }
        ]
      },
      { works: [], tasks: [helper] },
      10
    )
  ).toEqual([])
  const spaces = [...catalog.spaces, { slug: 'elsewhere', repoIds: ['shop'], projects: [] }]
  expect(ogWorkProjects({ ...catalog, spaces }, facts, 10)).toEqual([])
  const twin = { ...shop, id: 'remote', displayName: 'Remote', connectionId: 'ssh' }
  expect(ogWorkProjects({ ...catalog, repos: [shop, twin] }, facts, 10)).toEqual([])
})

it('never substitutes a worker or a parenthetical reference for a missing named project', () => {
  for (const name of ['missing', 'missing (shop)']) {
    const work = plan('stock', name)
    work.tasks[0].chatProject = 'shop'
    expect(
      ogWorkProjects(catalog, { works: [work], tasks: [record('stock', 1, 'works')] }, 10)
    ).toEqual([])
  }
})

it('ignores separators inside a nested annotation without ignoring a second known repo', () => {
  const work = plan('stock', 'shop (read, verify only (CSV))')
  expect(
    ogWorkProjects(catalog, { works: [work], tasks: [record('stock', 1, 'works')] }, 10)[0]
      ?.works?.[0].steps[0].group
  ).toBe('owner')
})

it('retains a tracked stalled row with no recorded stage', () => {
  const work = plan('tracked')
  work.tasks[0].kept = true
  work.state = 'done'
  work.stateWhy = HQ_WORK_STANDS
  expect(
    ogWorkProjects(catalog, { works: [work], tasks: [] }, 10)[0]?.works?.[0].steps[0]
  ).toMatchObject({ stage: null, stalled: true })
})

it('uses the reporting repo after a handoff to a different project', () => {
  const first = { ...record('chat:first', 2, 'works'), chatRepoId: 'shop' }
  first.task = first.current.task = ''
  const successor = {
    first: 'first',
    last: 'second',
    chats: ['first', 'second'],
    repoId: 'billing',
    title: 'Export',
    project: 'billing',
    planned: false,
    closed: false
  }
  const scoped = {
    ...catalog,
    repos: [shop, { id: 'billing', displayName: 'Billing', path: '/repo/billing' }]
  }
  const result = ogWorkProjects(scoped, { works: [], tasks: [first], chats: [successor] }, 10)
  expect(result[0]?.id).toBe('shop')
  expect(result[0]?.works?.[0].steps[0].group).toBe('owner')
})
