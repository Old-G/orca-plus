import { expect, it } from 'vitest'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import {
  initialOverviewProjects,
  linkedOverviewWork,
  overviewExcerpt,
  overviewPhoneProjectKey,
  overviewPhoneView
} from './mobile-headquarters-overview-model'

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
it('removes presentation boilerplate and technical locations without dropping the decision or changing the source', () => {
  const source =
    'Someone waits on the owner: Не выпускать №4821 до 12:00. https://example.invalid/notes/4821'
  expect(overviewExcerpt(source)).toBe('Не выпускать №4821 до 12:00.')
  expect(overviewExcerpt('Store /workspace/project/notes _all _unassigned')).toBe('Store')
  expect(overviewExcerpt('Заказ 3/4 готов?')).toBe('Заказ 3/4 готов?')
  expect(overviewExcerpt('orca://chat/session')).toBe('')
})

const cards: HeadquartersCard[] = [
  {
    ...base,
    decisions: [{ id: 'd', title: 'Не выкатывать до 12:00?', source: 'Plan', live: true }]
  },
  { ...base, workId: 'b', title: 'Refund emails', at: 2 },
  { ...base, workId: 'c', room: 'lab', title: 'Price import', at: 3 },
  { ...base, workId: 'd', project: '_unassigned', state: 'waiting', title: 'Loose note', at: 4 }
]

it('keeps a deep-linked work only in a matching room and disambiguates identical requests', () => {
  const twins = [cards[0], { ...cards[0], room: 'lab', workId: 'twin' }]
  const snapshot = { room: null, cards: twins }
  expect(linkedOverviewWork(snapshot, 'studio', 'a')).toBe('a')
  expect(linkedOverviewWork(snapshot, 'lab', 'a')).toBeNull()
  expect(linkedOverviewWork({ ...snapshot, room: 'foreign' }, null, 'a')).toBeNull()
  expect(linkedOverviewWork(snapshot, null, 'removed')).toBeNull()
  const expanded = initialOverviewProjects(twins, 'twin')
  const view = overviewPhoneView(twins, 'Feed', '', 'all', expanded)
  expect(view.asks.map((item) => item.area)).toEqual(['Studio', 'Lab'])
  expect(view.rows.flatMap((row) => (row.kind === 'work' ? [row.card.workId] : []))).toEqual([
    'twin'
  ])
})

it('keeps counts, open projects and their works steady under filters and search', () => {
  const folded = overviewPhoneView(cards, 'Feed', '', 'all', new Set())
  expect(folded.counts).toEqual({
    all: 4,
    needs: 1,
    stopped: 0,
    waiting: 1,
    going: 2,
    unled: 0,
    reminder: 0,
    quiet: 0
  })
  expect(folded.filters).toEqual(['all', 'needs', 'waiting', 'going'])
  expect(folded.asks.map((ask) => ask.text)).toEqual(['Не выкатывать до 12:00?'])
  expect(folded.rows.every((row) => row.kind === 'project' && !row.open)).toBe(true)
  // Same name in two areas stays two rows; an internal bucket never shows its raw id.
  expect(
    folded.rows.map((row) => (row.kind === 'project' ? [row.project.name, row.project.area] : []))
  ).toEqual([
    ['store', 'Studio'],
    ['', 'Studio'],
    ['store', 'Lab']
  ])

  const key = overviewPhoneProjectKey(folded.rows, 'b')
  expect(key).toBe(overviewPhoneProjectKey(folded.rows, 'a'))
  const expanded = new Set([key!])
  const works = (filter: 'all' | 'going' | 'quiet', search = '') =>
    overviewPhoneView(cards, 'Feed', search, filter, expanded).rows.flatMap((row) =>
      row.kind === 'work' ? [row.card.workId] : []
    )
  expect(works('all')).toEqual(['a', 'b'])
  expect(works('going')).toEqual(['b'])
  expect(works('all', 'refund')).toEqual(['b'])

  const quiet = overviewPhoneView(cards, 'Feed', '', 'quiet', expanded)
  expect(quiet.rows).toEqual([])
  expect(quiet.filters).toContain('quiet')
  expect(quiet.counts.all).toBe(4)
})
