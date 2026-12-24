import { expect, test } from 'vitest'
import type { OgeLink } from '../kernel/contract'
import { OgeStore } from './oge-store'

const launched = (from: string, to: string): OgeLink => ({
  from: { type: 'chat', id: from },
  rel: 'launched',
  to: { type: 'chat', id: to },
  at: 1
})

test('a write says what changed, and the same write again says nothing', () => {
  const store = new OgeStore(':memory:')
  const put = (state: string, seen: number) =>
    store.transaction('test', (tx) => tx.put('chat', 'c1', { state, last_activity_at: seen }))
  expect([put('working', 1), put('working', 1), put('working', 2), put('done', 3)]).toEqual([
    true,
    false,
    true,
    true
  ])
  const events = store.as('test').eventsAfter(0, 10)
  expect(events.map((event) => [event.kind, event.payload])).toEqual([
    ['chat.added', {}],
    ['chat.changed', { columns: ['state'] }]
  ])
  expect(() => store.transaction('test', (tx) => tx.put('chat', 'c1', { colour: 'red' }))).toThrow()
  store.close()
})

test('a source replaces its own links and leaves the others', () => {
  const store = new OgeStore(':memory:')
  store.transaction('test', (tx) => {
    tx.setLinks('a', [launched('c1', 'c2')])
    tx.setLinks('b', [launched('c1', 'c3')])
    tx.setLinks('a', [launched('c9', 'c2')])
  })
  const links = store.as('test').all('SELECT from_id, to_id, source FROM link ORDER BY to_id')
  expect(links).toEqual([
    { from_id: 'c9', to_id: 'c2', source: 'a' },
    { from_id: 'c1', to_id: 'c3', source: 'b' }
  ])
  store.close()
})

test('a write that throws leaves neither rows nor events', () => {
  const store = new OgeStore(':memory:')
  expect(() =>
    store.transaction('test', (tx) => {
      tx.put('work', 'w1', { key: 'k' })
      throw new Error('stop')
    })
  ).toThrow('stop')
  expect(store.as('test').eventsAfter(0, 10)).toEqual([])
  expect(store.as('test').get('work', 'w1')).toBeUndefined()
  store.close()
})
