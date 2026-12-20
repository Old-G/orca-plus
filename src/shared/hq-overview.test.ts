import { expect, it } from 'vitest'
import type { HeadquartersCard } from './hq-headquarters'
import { overviewAsks, overviewCounts, overviewInitials, overviewProjects } from './hq-overview'

const base: HeadquartersCard = {
  workId: 'a',
  revision: 0,
  room: 'studio',
  project: 'store',
  title: 'Order cancellation',
  goal: '',
  origin: 'lead',
  plan: null,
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
const ask = { id: 'd', title: 'Не выкатывать до 12:00?', source: 'Plan' }
const open = {
  id: 'q',
  title: 'Is stock released?',
  source: 'Chat',
  pending: false,
  open: true,
  answers: []
}

it('puts every work in one status and never shows internal buckets', () => {
  const cards: HeadquartersCard[] = [
    { ...base, workId: 'a', decisions: [ask], questions: [open], review: true, at: 5 },
    { ...base, workId: 'b', decisions: [ask], at: 4 },
    { ...base, workId: 'c', questions: [open], review: true },
    { ...base, workId: 'd', review: true },
    { ...base, workId: 'e', room: 'lab', state: 'done' },
    { ...base, workId: 'f', project: '_unassigned', state: 'idle' }
  ]
  expect(overviewCounts(cards)).toEqual({
    all: 6,
    needs: 2,
    waiting: 1,
    going: 0,
    unled: 1,
    quiet: 2
  })
  expect(overviewAsks(cards)).toMatchObject({
    total: 2,
    asks: [{ text: 'Не выкатывать до 12:00?', card: { workId: 'a' } }]
  })
  const projects = overviewProjects(cards)
  expect(projects.map((p) => [p.name, p.area, p.rows.length])).toEqual([
    ['store', 'Studio', 4],
    ['store', 'Lab', 1],
    ['', 'Studio', 1]
  ])
  expect(overviewInitials('Магазин подарков')).toBe('МП')
})
