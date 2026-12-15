import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HqJournalInput } from '../../../shared/hq-journal'
import { PulseCore } from './pulse-core'
import { PulseDb, pulseDbPath } from './pulse-db'
import { addInboxItem, listInbox } from './pulse-inbox'
import { listJournal } from './pulse-journal'
import { PulseReadCache, floorToHour } from './pulse-read-cache'

const HOUR = 60 * 60 * 1000
const directories: string[] = []
const open: { close: () => void }[] = []

afterEach(async () => {
  for (const db of open.splice(0)) {
    db.close()
  }
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

/** A PulseDb on a file whose clock the test moves, and a plain connection for exact reads. */
async function setup(): Promise<{ db: PulseDb; raw: PulseCore; clock: { at: number } }> {
  const directory = await mkdtemp(join(tmpdir(), 'orca-pulse-cache-'))
  directories.push(directory)
  const path = pulseDbPath(directory)
  const clock = { at: 100 * HOUR }
  let id = 0
  const db = new PulseDb(path, { now: () => clock.at, newId: () => `id-${++id}` })
  const raw = new PulseCore(path, { now: () => clock.at, newId: () => `raw-${++id}` })
  open.push(db, raw)
  return { db, raw, clock }
}

function entry(at: number, title: string): HqJournalInput {
  return {
    workspace: 'acme',
    kind: 'waiting.open',
    project: 'acme-api',
    address: null,
    sessionId: null,
    personId: null,
    title,
    needs: 'owner:reply',
    replyTo: null,
    refKind: 'waiting',
    refId: title,
    source: 'test',
    dedupeKey: `t:${title}`,
    at
  }
}

describe('PulseReadCache', () => {
  it('loads once per key and generation, and drops the least recent past its size', () => {
    const cache = new PulseReadCache<number>(2)
    let loads = 0
    const load = () => {
      loads += 1
      return [loads]
    }
    expect(cache.read('a', 'g1', load)).toEqual([1])
    expect(cache.read('a', 'g1', load)).toEqual([1])
    expect(loads).toBe(1)
    expect(cache.read('a', 'g2', load)).toEqual([2])
    cache.read('b', 'g2', load)
    cache.read('a', 'g2', load)
    cache.read('c', 'g2', load)
    expect(loads).toBe(4)
    // Why: 'a' was read after 'b', so 'b' went out when 'c' came in.
    cache.read('a', 'g2', load)
    expect(loads).toBe(4)
    cache.read('b', 'g2', load)
    expect(loads).toBe(5)
  })

  it('gives each caller its own array', () => {
    const cache = new PulseReadCache<number>()
    cache.read('a', 'g', () => [1, 2]).push(3)
    expect(cache.read('a', 'g', () => [9])).toEqual([1, 2])
  })

  it('rounds down to the hour', () => {
    expect(floorToHour(5 * HOUR + 1)).toBe(5 * HOUR)
    expect(floorToHour(5 * HOUR)).toBe(5 * HOUR)
  })
})

describe('PulseDb cached reads', () => {
  it('a poller asking every minute for the last hour reads SQLite once while nothing is written', async () => {
    const { db, clock } = await setup()
    db.addInboxItem({ kind: 'test', title: 'one' })
    const core = (db as unknown as { core: PulseCore }).core
    const prepare = vi.spyOn(core.db, 'prepare')
    for (let minute = 1; minute <= 5; minute += 1) {
      clock.at = 100 * HOUR + minute * 60_000
      expect(db.listInbox({ includeDone: true, since: clock.at - HOUR })).toHaveLength(1)
    }
    const reads = prepare.mock.calls.filter(([sql]) => sql.includes('FROM inbox'))
    expect(reads).toHaveLength(1)
  })

  it('inbox: a rounded since returns exactly what the exact query returns', async () => {
    const { db, raw, clock } = await setup()
    for (const minutes of [0, 10, 20, 50, 70]) {
      clock.at = 100 * HOUR + minutes * 60_000
      db.addInboxItem({ kind: 'test', title: `at ${minutes}` })
    }
    for (const since of [100 * HOUR, 100 * HOUR + 15 * 60_000, 100 * HOUR + 50 * 60_000]) {
      const options = { includeDone: true, kind: 'test', since }
      expect(db.listInbox(options)).toEqual(listInbox(raw, options))
    }
  })

  it('inbox: a write by another connection shows on the next read', async () => {
    const { db, raw } = await setup()
    db.addInboxItem({ kind: 'test', title: 'one' })
    expect(db.listInbox().map((item) => item.title)).toEqual(['one'])
    addInboxItem(raw, { kind: 'test', title: 'two' })
    expect(
      db
        .listInbox()
        .map((item) => item.title)
        .sort()
    ).toEqual(['one', 'two'])
  })

  it('inbox: a write through the same PulseDb shows on the next read', async () => {
    const { db } = await setup()
    const { record } = db.addInboxItem({ kind: 'test', title: 'one' })
    expect(db.listInbox()).toHaveLength(1)
    db.markInboxDone(record.id)
    expect(db.listInbox()).toHaveLength(0)
  })

  it('journal: newest first with a LIMIT, a rounded since keeps the exact rows', async () => {
    const { db, raw } = await setup()
    const base = 100 * HOUR
    db.recordJournal(
      [0, 5, 10, 30, 40, 55].map((minutes) => entry(base + minutes * 60_000, `m${minutes}`))
    )
    for (const limit of [2, 4, 10]) {
      for (const since of [base + 7 * 60_000, base + 31 * 60_000]) {
        const query = { since, limit }
        expect(db.listJournal(query)).toEqual(listJournal(raw, query))
        const oldest = { since, limit, oldestFirst: true }
        expect(db.listJournal(oldest)).toEqual(listJournal(raw, oldest))
      }
    }
  })

  it('journal: a raw write by another connection shows on the next read', async () => {
    const { db, raw } = await setup()
    db.recordJournal([entry(100 * HOUR, 'one')])
    expect(db.listJournal()).toHaveLength(1)
    raw.db.exec('DELETE FROM journal')
    expect(db.listJournal()).toHaveLength(0)
  })
})
