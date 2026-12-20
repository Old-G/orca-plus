import { expect, it, vi } from 'vitest'
import type { HeadquartersCard } from '../../shared/hq-headquarters'
import { composeWorktreeId } from '../../shared/worktree/id'
import { reviewMemory } from './hq-incoming-targets'
import type { IncomingInput } from './hq-incoming-input'
import type { IncomingHost } from './hq-incoming-scope'

vi.mock('./hq-incoming-scope', () => ({
  routeStamp: (_host: unknown, _scope: unknown, id: string) => ({
    session: { worktreeId: 'test-tree', project: 'sample', address: id },
    repoId: 'repo',
    stamp: 'native'
  }),
  newWorkspace: (_host: unknown, _scope: unknown, id: string) => ({
    project: id,
    worktree: id,
    stamp: 'new'
  })
}))

const scope = {
  key: 'office',
  room: 'room',
  projects: ['sample'],
  repos: ['repo', 'unrelated'],
  projectOfRepo: new Map([['repo', 'sample']]),
  placeProject: null,
  watchedLead: null,
  dmHistory: false
}
const source = {
  answer: { waitingId: 'waiting' },
  waiting: { agentSessionId: 'first' },
  address: { sessionId: 'first', room: 'room' }
} as IncomingInput
function work(id = 'first'): HeadquartersCard {
  return {
    workId: id,
    revision: 1,
    title: id,
    goal: 'check',
    origin: 'plan',
    room: 'room',
    project: 'sample',
    plan: id,
    lead: id,
    worktreeId: composeWorktreeId('repo', '/example'),
    address: 'sample',
    members: [id],
    closed: false,
    review: false,
    state: 'going',
    finished: 0,
    total: 1,
    next: 'next',
    decision: '',
    at: 1,
    decisions: [],
    questions:
      id === 'first'
        ? [
            {
              id: 'waiting',
              asker: id,
              open: true,
              pending: true,
              title: 'Question',
              source: 'test',
              answers: []
            }
          ]
        : []
  }
}
function resolve(cards: HeadquartersCard[]) {
  const host = { runtime: { pulseHeadquarters: () => ({ cards }) } } as unknown as IncomingHost
  return reviewMemory(host, source, scope)
}
it.each(['closed', 'done', 'stale', 'reassigned', 'competing', 'detached'])(
  'does not propose an unsafe exact assignment after %s',
  (reason) => {
    const first = work()
    const cards = [first]
    if (reason === 'closed') {
      first.closed = true
    }
    if (reason === 'done') {
      first.state = 'done'
    }
    if (reason === 'stale') {
      first.result = { stale: true } as HeadquartersCard['result']
    }
    if (reason === 'reassigned') {
      first.lead = 'replacement'
      first.questions[0].asker = 'replacement'
    }
    if (reason === 'competing') {
      cards.push({ ...work('other'), members: ['first'] })
    }
    if (reason === 'detached') {
      first.questions = []
    }
    const result = resolve(cards)
    expect(result.ambiguous).toBe(true)
    expect(result.suggested).toBeNull()
    expect(result.routes).toEqual([])
    expect(result.work).toBeUndefined()
  }
)
it('keeps the original assignment stable across unrelated activity and binds a new chat only to that work', () => {
  const active = work()
  const first = resolve([active])
  expect(first.suggested).toBeTruthy()
  expect(first.routes.filter((r) => !r.session).map((r) => [r.repo, r.target.workId])).toEqual([
    ['repo', 'first']
  ])
  const other = work('other')
  expect(resolve([other, active]).basis).toBe(first.basis)
  active.revision += 1
  expect(resolve([other, active]).basis).not.toBe(first.basis)
})
