import { expect, it } from 'vitest'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import { linkedOverviewWork } from './mobile-headquarters-overview-model'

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
it('keeps a deep-linked work only in a matching room', () => {
  const twins = [base, { ...base, room: 'lab', workId: 'twin' }]
  const snapshot = { room: null, cards: twins }
  expect(linkedOverviewWork(snapshot, 'studio', 'a')).toBe('a')
  expect(linkedOverviewWork(snapshot, 'lab', 'a')).toBeNull()
  expect(linkedOverviewWork({ ...snapshot, room: 'foreign' }, null, 'a')).toBeNull()
  expect(linkedOverviewWork(snapshot, null, 'removed')).toBeNull()
})
