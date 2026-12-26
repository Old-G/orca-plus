import { expect, it } from 'vitest'
import { sameHqIntakeContent } from './hq-intake-content'

const card = {
  channel: 'D1',
  ts: '1792600000.000100',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U1',
  venue: 'dm',
  text: 'Can you check the label?',
  links: [],
  files: [],
  permalink: null,
  at: 1792600000000,
  project: 'store',
  repoId: 'r1',
  summary: 'Label'
}
const ref = (change: object = {}) => JSON.stringify({ ...card, ...change })

it('the Manual stamp put on a card during the owner press leaves it the same card', () => {
  expect(sameHqIntakeContent(ref({ byHand: true }), ref())).toBe(true)
  expect(sameHqIntakeContent(ref({ byHand: true, deliveryPending: true }), ref())).toBe(true)
  const noChat = { pick: 'hq', project: null, why: 'no live chat', wait: true }
  expect(sameHqIntakeContent(ref({ byHand: true }), ref({ noChat }))).toBe(true)
  expect(sameHqIntakeContent(ref({ byHand: true, text: 'And one more thing' }), ref())).toBe(false)
  expect(sameHqIntakeContent(null, ref())).toBe(false)
  expect(sameHqIntakeContent('not a card', 'other')).toBe(false)
})
