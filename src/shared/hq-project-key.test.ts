import { expect, it } from 'vitest'
import type { HeadquartersCard } from './hq-headquarters'
import { withOpenChats } from './hq-headquarters-chats'
import { overviewProjects } from './hq-overview'
import { parseBoardLabels, resolveProjectIdentity } from './hq-project-key'

const config = {
  home: { 'app-core': { label: 'App', plans: { app: 'App', tool: 'App' } } },
  work: {
    'acme-store': {
      label: 'Store',
      plans: { store: 'Store', cart: 'Cart' },
      parts: ['store-api', 'STORE-worker', 'store-batch']
    },
    'store-batch': { label: 'Batch', parts: ['store-batch-job'] }
  }
}
const index = parseBoardLabels(config, null)!
const resolve = (card: Parameters<typeof resolveProjectIdentity>[1]) =>
  resolveProjectIdentity(index, { hqProject: 'HQ', ...card })

it('resolves plan prefix, then the lead project, then Unsorted, and never reads the room', () => {
  const app = { key: 'project:app-core', label: 'App' }
  expect(resolve({ plan: '2026-12-01-tool-x', project: 'HQ', room: '_all' })).toEqual(app)
  expect(resolve({ plan: '2026-12-01-app', project: 'HQ', room: 'home' })).toEqual(app)
  expect(resolve({ plan: '2026-12-01-cart-plan', project: 'HQ', room: '_all' })).toEqual({
    key: 'project:acme-store',
    label: 'Store'
  })
  expect(resolve({ plan: '2026-12-01-unknown', project: 'App-Core', room: 'x' })).toEqual(app)
  expect(resolve({ plan: '2026-12-01-unknown', project: 'HQ', room: '_all' })).toEqual({
    key: 'project:_unsorted',
    label: 'Unsorted'
  })
  expect(resolve({ plan: '2026-12-01-unknown', project: null })?.label).toBe('Unsorted')
  expect(resolve({ plan: '2026-11-13-store-sync', project: null, room: null })?.label).toBe('Store')
})

it('a part is its parent, one level only, and an unlisted repo keeps its own name', () => {
  expect(index.parents).toEqual({
    'store-api': 'acme-store',
    'store-worker': 'acme-store',
    'store-batch': 'acme-store'
  })
  expect(resolve({ project: 'store-api' })?.key).toBe('project:acme-store')
  expect(resolve({ plan: 'zzz', project: 'Store-Worker' })?.label).toBe('Store')
  expect(resolve({ project: 'store-batch' })?.label).toBe('Store')
  expect(resolve({ project: 'store-batch-job' })).toBeUndefined()
  expect(resolve({ project: 'other-repo' })).toBeUndefined()
  expect(resolve({ project: 'HQ' })).toEqual({ key: 'project:_hq', label: 'HQ' })
  expect(resolve({ plan: 'zzz', project: 'other-repo' })).toBeUndefined()
})

function card(
  workId: string,
  room: string,
  project: string,
  plan: string | null
): HeadquartersCard {
  const found = resolve({ plan, room, project })
  return {
    workId,
    revision: 0,
    room,
    project,
    ...(found && { projectKey: found.key, projectLabel: found.label }),
    title: workId,
    goal: '',
    origin: 'x',
    plan,
    lead: null,
    worktreeId: null,
    address: null,
    members: [],
    closed: false,
    review: false,
    state: 'going',
    finished: 0,
    total: 0,
    next: '',
    decision: '',
    at: 1,
    questions: [],
    decisions: []
  }
}

it('Headquarters shows one group per project across rooms', () => {
  const groups = overviewProjects([
    card('a', '_all', 'HQ', '2026-12-01-app'),
    card('b', 'home', 'app-core', null),
    card('c', 'work', 'store-api', null),
    card('d', '_all', 'HQ', '2026-12-01-store')
  ]).map((group) => [group.name, group.rows.map((row) => row.workId).sort()])
  expect(groups.sort()).toEqual([
    ['App', ['a', 'b']],
    ['Store', ['c', 'd']]
  ])
})

it('an open chat joins the group its repo belongs to, by slug first and then by name', () => {
  const chat = (session: string, project: string, slug?: string) => ({
    session,
    project,
    slug,
    room: 'work',
    title: session,
    at: 1,
    needsOwner: false,
    group: 'working',
    lead: false
  })
  const cards = withOpenChats(
    {
      room: null,
      cards: [],
      projectIndex: { projects: index.projects, parents: index.parents, hqProject: 'HQ' }
    },
    [
      chat('s1', 'Store API checkout', 'store-api'),
      chat('s2', 'acme-store'),
      chat('s3', 'other-repo', 'other-repo'),
      chat('s4', 'HQ')
    ]
  )
  expect(
    overviewProjects(cards)
      .map((group) => [group.name, group.rows.length])
      .sort()
  ).toEqual([
    ['HQ', 1],
    ['Store', 2],
    ['other-repo', 1]
  ])
})
