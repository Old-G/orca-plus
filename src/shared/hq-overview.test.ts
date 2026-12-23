import { expect, it } from 'vitest'
import { withOpenChats } from './hq-headquarters-chats'
import { workStatus, type HeadquartersCard } from './hq-headquarters'
import {
  overviewAsks,
  overviewCounts,
  overviewInitials,
  overviewLine,
  overviewProjects,
  overviewStatus
} from './hq-overview'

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
    {
      ...base,
      workId: 'a',
      chatOpen: true,
      decisions: [ask],
      questions: [open],
      review: true,
      at: 5
    },
    { ...base, workId: 'b', decisions: [{ ...ask, live: true }], at: 4 },
    { ...base, workId: 'c', questions: [open], review: true },
    { ...base, workId: 'd', review: true },
    { ...base, workId: 'e', room: 'lab', state: 'done' },
    { ...base, workId: 'f', project: '_unassigned', state: 'idle' }
  ]
  expect(overviewCounts(cards)).toEqual({
    all: 6,
    needs: 2,
    stopped: 0,
    waiting: 1,
    going: 0,
    unled: 1,
    reminder: 0,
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

it('a finished report is not a needs-you card on the phone', () => {
  const report = {
    version: 1,
    attempt: 1,
    phase: 'reported',
    scope: '',
    evidence: 'Tests pass',
    reason: '',
    at: 9,
    lead: 'lead-1',
    stale: false,
    token: 't'
  } as const
  const asked = { ...base, decisions: [ask] }
  const cards = withOpenChats(
    {
      room: 'studio',
      cards: [
        { ...asked, workId: 'old record', at: 99 },
        { ...base, workId: 'changed, chat closed', result: { ...report, stale: true }, at: 98 },
        { ...base, workId: 'finished', lead: 'lead-1', result: report },
        { ...asked, workId: 'open chat asks', members: ['worker-1'] },
        { ...asked, workId: 'live card', decisions: [{ ...ask, live: true }], at: 2 },
        { ...asked, workId: 'live, unrouted', decisions: [{ ...ask, live: true }], review: true },
        {
          ...base,
          workId: 'old answer, unrouted',
          questions: [{ ...open, pending: true }],
          review: true
        },
        { ...base, workId: 'worker asks its open lead', lead: 'lead-2', members: ['worker-2'] },
        { ...base, workId: 'worker asks, no lead', members: ['worker-3'], at: 0 }
      ]
    },
    ['lead-1', 'lead-2', 'worker-1', 'worker-2', 'worker-3'].map((session) => ({
      session,
      title: session,
      project: 'store',
      at: 5,
      needsOwner: session === 'worker-2' || session === 'worker-3',
      group: 'done',
      lead: session.startsWith('lead')
    }))
  )
  expect(cards.map((card) => [card.workId, workStatus(card), overviewStatus(card)])).toEqual([
    ['live card', 'Needs you', 'needs'],
    ['open chat asks', 'Needs you', 'needs'],
    ['live, unrouted', 'Needs you', 'needs'],
    ['old answer, unrouted', 'Check routing', 'unled'],
    ['worker asks, no lead', 'Needs you', 'needs'],
    ['finished', 'Reported', 'quiet'],
    ['worker asks its open lead', 'In progress', 'going'],
    ['old record', 'Reminder', 'reminder'],
    ['changed, chat closed', 'Reminder', 'reminder']
  ])
})

const plan = {
  ...base,
  plan: 'HQ/runs/a.md',
  lead: 'lead-1',
  closed: true,
  next: 'T3 · Write docs'
}

it('an unfinished plan whose lead chat is closed is not In progress', () => {
  expect(overviewStatus(plan)).toBe('unled')
  expect(overviewLine(plan, plan.title)).toBe('T3 · Write docs')
  const worker = {
    session: 'worker-1',
    title: 'W',
    project: 'store',
    at: 5,
    needsOwner: false,
    group: 'working',
    lead: false
  }
  const card = { ...plan, members: ['worker-1'] }
  const [open] = withOpenChats({ room: 'studio', cards: [card] }, [worker])
  expect(overviewStatus(open)).toBe('going')
  const [led] = withOpenChats({ room: 'studio', cards: [card] }, [
    { ...worker, session: 'lead-1', lead: true }
  ])
  expect(overviewStatus(led)).toBe('going')
  expect(overviewStatus({ ...plan, state: 'done' })).toBe('quiet')
  expect(overviewStatus({ ...plan, plan: null })).toBe('going')
  const stopped = { text: 'Done for now', at: 2, closed: true }
  expect(overviewStatus({ ...plan, stopped })).toBe('stopped')
  expect(overviewStatus({ ...plan, decisions: [{ ...ask, live: true }] })).toBe('needs')
})

it('a closed chat that waits for a person stays Waiting', () => {
  expect(overviewStatus({ ...plan, questions: [open] })).toBe('waiting')
  expect(overviewStatus({ ...plan, state: 'waiting' })).toBe('waiting')
  expect(overviewStatus({ ...base, closed: true, questions: [open] })).toBe('waiting')
})
