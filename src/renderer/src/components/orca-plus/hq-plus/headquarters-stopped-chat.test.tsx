import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { HeadquartersFeed } from './HeadquartersFeed'

const card: HeadquartersCard = {
  workId: 'chat:a',
  revision: 0,
  room: 'work',
  project: 'Store',
  title: 'Order cancellation',
  goal: '',
  origin: 'Chat',
  plan: null,
  lead: 'a',
  worktreeId: null,
  address: null,
  members: ['a'],
  closed: true,
  review: false,
  state: 'idle',
  finished: 0,
  total: 0,
  next: '',
  decision: '',
  at: 1,
  questions: [],
  decisions: []
}
const overview = (next: HeadquartersCard) =>
  renderToStaticMarkup(
    <HeadquartersFeed
      cards={[next]}
      current={null}
      notice={null}
      collapsed
      drafts={new Map()}
      onPick={() => {}}
    />
  )

it('a stopped chat shows its last answer on the Mac overview', () => {
  const said = { text: 'Refunds are live; the staging check is left', at: 1, closed: false }
  const stopped = overview({ ...card, stopped: said })
  expect(stopped).toContain('Chat stopped')
  expect(stopped).toContain('Refunds are live; the staging check is left')
  expect(overview({ ...card, next: 'Older step', stopped: { ...said, closed: true } })).toMatch(
    /Chat closed.*Refunds are live/s
  )
  const silent = overview({ ...card, stopped: { ...said, text: '', silent: true } })
  expect(silent).toMatch(/Chat silent.*No activity for 30 minutes, the turn is not finished/s)
  const asks = overview({
    ...card,
    stopped: said,
    decisions: [{ id: 'd', title: 'Ship it today?', source: 'Plan', live: true }]
  })
  expect(asks).toContain('Ship it today?')
  expect(asks).not.toContain('Refunds are live')
})
