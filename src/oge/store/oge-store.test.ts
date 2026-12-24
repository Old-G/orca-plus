import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import type { OgeLink } from '../kernel/contract'
import { CORE_MIGRATIONS, migrate } from './oge-migrations'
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

test('a base with made-up work ids loses only them and reads the plans again', () => {
  const db = new DatabaseSync(':memory:')
  migrate(db, 'core', CORE_MIGRATIONS.slice(0, 1))
  db.exec(`INSERT INTO work (id, key) VALUES ('plan:a', 'a'), ('w1', 'b');
    INSERT INTO event (at, actor, kind, entity, entity_id, payload, dedupe_key) VALUES
      (1, 'reader', 'plan.changed', 'work', 'plan:a', '{}', 'plan:a:1'),
      (1, 'reader', 'plan.changed', 'work', 'w1', '{}', 'plan:b:1');
    INSERT INTO link VALUES ('chat', 'c1', 'belongs_to', 'work', 'plan:a', 's', 1),
      ('chat', 'c2', 'belongs_to', 'work', 'w1', 's', 1);
    INSERT INTO oge_state VALUES ('plans', '{"a":1,"b":1}'), ('pulse:works', '{}')`)
  migrate(db, 'core', CORE_MIGRATIONS)
  const all = (query: string) =>
    db
      .prepare(query)
      .all()
      .map((row) => Object.values(row)[0])
  expect(all('SELECT id FROM work')).toEqual(['w1'])
  expect(all('SELECT dedupe_key FROM event')).toEqual(['plan:b:1'])
  expect(all('SELECT from_id FROM link')).toEqual(['c2'])
  expect(all('SELECT name FROM oge_state')).toEqual(['pulse:works'])
  db.close()
})
