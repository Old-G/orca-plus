import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { OgePart } from '../kernel/part'
import { openPulse } from '../read-orca/pulse-source'
import { OgeStore } from '../store/oge-store'
import { feedPart, runPass } from './oge-pass'
import { createPulseFixture } from './pulse-fixture'

let dir: string
let pulseDb: string
let runsDir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-'))
  pulseDb = join(dir, 'pulse.db')
  runsDir = join(dir, 'runs')
  mkdirSync(runsDir)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function count(db: DatabaseSync, query: string): number {
  return Number(db.prepare(query).get()?.n)
}

test('the live base opens read only', async () => {
  createPulseFixture(pulseDb, 20).close()
  const before = readFileSync(pulseDb)
  const pulse = openPulse(pulseDb)
  expect(() => pulse.exec("UPDATE people SET name = 'x'")).toThrow(/readonly/)
  expect(() => pulse.exec('CREATE TABLE extra (id TEXT)')).toThrow(/readonly/)
  pulse.close()
  const store = new OgeStore(':memory:')
  const result = await runPass({ store, pulseDb, runsDir, parts: [] })
  expect(result.errors).toEqual({})
  expect(count(store.db, 'SELECT COUNT(*) AS n FROM message')).toBe(20)
  expect(readFileSync(pulseDb).equals(before)).toBe(true)
  store.close()
  expect(() => openPulse(join(dir, 'absent.db'))).toThrow()
})

test('a change in the live base is one event, and an unchanged pass writes none', async () => {
  const live = createPulseFixture(pulseDb, 3)
  const store = new OgeStore(':memory:')
  const pass = () => runPass({ store, pulseDb, runsDir, parts: [] })
  await pass()
  const settled = count(store.db, 'SELECT COUNT(*) AS n FROM event')
  await pass()
  expect(count(store.db, 'SELECT COUNT(*) AS n FROM event')).toBe(settled)
  live
    .prepare("UPDATE sessions SET state = 'closed', closed_at = ? WHERE session_id = 's1'")
    .run(Date.now())
  live.close()
  await pass()
  expect(store.as('test').eventsAfter(settled, 10)).toMatchObject([
    { kind: 'chat.changed', entityId: 's1', payload: { columns: ['state', 'closed_at'] } }
  ])
  store.close()
})

test('letters and command cards leave no text in OGE', async () => {
  const live = createPulseFixture(pulseDb, 1)
  live.exec(`INSERT INTO conversations VALUES ('mail', 'gmail:1', 'Letter', 1);
    INSERT INTO conversation_messages VALUES ('mail', '1', 'in', 'U1', 'private letter', NULL, 1, NULL);
    INSERT INTO drafts VALUES ('d1', 'other', NULL, 'curl -H secret', NULL, NULL, 'sent', 1, 1)`)
  live.close()
  const store = new OgeStore(':memory:')
  await runPass({ store, pulseDb, runsDir, parts: [] })
  expect(count(store.db, 'SELECT COUNT(*) AS n FROM message')).toBe(1)
  expect(store.as('test').get('approval', 'd1')).toMatchObject({ status: 'sent', body: null })
  store.close()
})

test('a part that fails keeps its place and does not stop the others', async () => {
  createPulseFixture(pulseDb, 3).close()
  let broken = true
  const got: number[] = []
  const parts: OgePart[] = [
    {
      row: 'g2',
      name: 'weak',
      migrations: [{ version: 1, sql: 'CREATE TABLE weak_seen (seq INTEGER PRIMARY KEY)' }],
      onEvents: (events, tx) => {
        for (const event of events) {
          tx.db.prepare('INSERT INTO weak_seen VALUES (?)').run(event.seq)
        }
        if (broken) {
          throw new Error('boom')
        }
      }
    },
    {
      row: 'g3',
      name: 'strong',
      onEvents: (events) => got.push(...events.map((event) => event.seq))
    }
  ]
  const store = new OgeStore(':memory:', parts)
  const result = await runPass({ store, pulseDb, runsDir, parts })
  expect(result.errors).toEqual({ 'part:weak': 'boom' })
  expect(count(store.db, 'SELECT COUNT(*) AS n FROM weak_seen')).toBe(0)
  broken = false
  await feedPart(store, parts[0]!)
  expect(count(store.db, 'SELECT COUNT(*) AS n FROM weak_seen')).toBe(got.length)
  store.close()
})

test('a plan file becomes a work, once per edit', async () => {
  createPulseFixture(pulseDb, 0).close()
  writeFileSync(
    join(runsDir, '2026-01-01-demo.md'),
    '# Demo work\n\nLead chat: chat/lead-demo (11111111)\n\n| # | Task | Status |\n|---|---|---|\n| A1 | First | done |\n'
  )
  const store = new OgeStore(':memory:')
  await runPass({ store, pulseDb, runsDir, parts: [] })
  await runPass({ store, pulseDb, runsDir, parts: [] })
  expect(store.as('test').all('SELECT key, state FROM work')).toEqual([
    { key: '2026-01-01-demo', state: 'going' }
  ])
  expect(count(store.db, "SELECT COUNT(*) AS n FROM event WHERE kind = 'plan.changed'")).toBe(1)
  store.close()
})
