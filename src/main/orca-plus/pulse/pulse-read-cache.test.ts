import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
  it('serves a key at its generation, rereads on a new one, and forgets the least recent', () => {
    const cache = new PulseReadCache<string>(2)
    expect(cache.read('a', 'g1', () => ['a1'])).toEqual(['a1'])
    expect(cache.read('a', 'g1', () => ['stale'])).toEqual(['a1'])
    expect(cache.read('a', 'g2', () => ['a2'])).toEqual(['a2'])
    cache.read('b', 'g2', () => ['b2'])
    cache.read('a', 'g2', () => ['unused'])
    cache.read('c', 'g2', () => ['c2'])
    // Why: 'a' was read after 'b', so 'b' went out when 'c' came in.
    expect(cache.read('a', 'g2', () => ['new'])).toEqual(['a2'])
    expect(cache.read('b', 'g2', () => ['b-again'])).toEqual(['b-again'])
  })

  it('does not keep a result larger than a quarter of its row budget', () => {
    const cache = new PulseReadCache<number>(16, 8)
    cache.read('big', 'g', () => [1, 2, 3])
    expect(cache.read('big', 'g', () => [9])).toEqual([9])
    cache.read('small', 'g', () => [1, 2])
    expect(cache.read('small', 'g', () => [9])).toEqual([1, 2])
  })

  it('keeps the total rows within budget, counting a replaced key once', () => {
    const cache = new PulseReadCache<number>(16, 8)
    cache.read('a', 'g1', () => [1, 2])
    cache.read('a', 'g2', () => [1, 2])
    cache.read('b', 'g1', () => [1, 2])
    cache.read('c', 'g1', () => [1, 2])
    cache.read('d', 'g1', () => [1, 2])
    // Why: 8 rows fit; a replaced 'a' counted twice would have pushed 'a' out already.
    expect(cache.read('a', 'g2', () => [9])).toEqual([1, 2])
    cache.read('e', 'g1', () => [1, 2])
    expect(cache.read('b', 'g1', () => [9])).toEqual([9])
  })

  it('gives each caller its own rows', () => {
    const cache = new PulseReadCache<{ label: string }>()
    cache.read('a', 'g', () => [{ label: 'Approve' }])[0].label = 'edited'
    const hit = cache.read('a', 'g', () => [{ label: 'other' }])
    expect(hit).toEqual([{ label: 'Approve' }])
    hit[0].label = 'edited again'
    expect(cache.read('a', 'g', () => [])).toEqual([{ label: 'Approve' }])
  })

  it('rounds down to the hour', () => {
    expect(floorToHour(5 * HOUR + 1)).toBe(5 * HOUR)
    expect(floorToHour(5 * HOUR)).toBe(5 * HOUR)
  })
})

describe('PulseDb cached reads', () => {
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
    const titles = (since: number) =>
      db.listInbox({ since: 100 * HOUR + since * 60_000 }).map((item) => item.title)
    expect(titles(15)).toEqual(['at 70', 'at 50', 'at 20'])
    expect(titles(50)).toEqual(['at 70', 'at 50'])
    expect(titles(0)).toEqual(['at 70', 'at 50', 'at 20', 'at 10', 'at 0'])
  })

  it('inbox: a rounded doneSince returns exactly the cards closed with a button since then', async () => {
    const { db, raw, clock } = await setup()
    for (const minutes of [0, 10, 20, 50, 70]) {
      clock.at = 100 * HOUR + minutes * 60_000
      const { record } = db.addInboxItem({ kind: 'test', title: `at ${minutes}` })
      db.markInboxDone(record.id, minutes === 20 ? undefined : 'approved')
    }
    for (const doneSince of [100 * HOUR, 100 * HOUR + 15 * 60_000, 100 * HOUR + 50 * 60_000]) {
      const options = { includeDone: true, pressed: true, since: 99 * HOUR, doneSince }
      expect(db.listInbox(options)).toEqual(listInbox(raw, options))
    }
    const titles = (minutes: number) =>
      db
        .listInbox({ includeDone: true, pressed: true, doneSince: 100 * HOUR + minutes * 60_000 })
        .map((item) => item.title)
    expect(titles(15)).toEqual(['at 70', 'at 50'])
    expect(titles(0)).toEqual(['at 70', 'at 50', 'at 10', 'at 0'])
  })

  // Review of #226: a card made before the hour cut and closed after it must come out of the cache
  // exactly as out of the direct query, for each of since, doneSince and both, hit or miss.
  it('inbox: a card made before the cut and closed after it reads the same as the direct query', async () => {
    const { db, raw, clock } = await setup()
    const made = (minutes: number, title: string, action?: string) => {
      clock.at = 100 * HOUR + minutes * 60_000
      return { title, record: db.addInboxItem({ kind: 'test', title }).record, action }
    }
    const cards = [
      made(-40, 'old, closed late', 'approved'),
      made(-50, 'old, closed early', 'approved'),
      made(-30, 'old, open'),
      made(10, 'new, closed', 'approved'),
      made(20, 'new, open')
    ]
    const closeAt: Record<string, number> = {
      'old, closed late': 30,
      'old, closed early': -10,
      'new, closed': 40
    }
    for (const { title, record, action } of cards) {
      if (action) {
        clock.at = 100 * HOUR + closeAt[title] * 60_000
        db.markInboxDone(record.id, action)
      }
    }
    clock.at = 100 * HOUR + 59 * 60_000
    // Why: first reads of their keys, and chosen so each cut removes a row the rounded query admits;
    // each is read twice, the second a cache hit.
    const titlesOf = (since: number | undefined, doneSince: number | undefined) =>
      db
        .listInbox({
          includeDone: true,
          pressed: true,
          ...(since === undefined ? {} : { since: 100 * HOUR + since * 60_000 }),
          ...(doneSince === undefined ? {} : { doneSince: 100 * HOUR + doneSince * 60_000 })
        })
        .map((item) => item.title)
    for (let pass = 0; pass < 2; pass += 1) {
      expect(titlesOf(-45, 35)).toEqual(['new, closed'])
      expect(titlesOf(-45, 5)).toEqual(['new, closed', 'old, closed late'])
      expect(titlesOf(undefined, 35)).toEqual(['new, closed'])
      expect(titlesOf(5, 5)).toEqual(['new, closed'])
    }
    const minutes = [-55, -45, -20, 0, 5, 25, 35, 45]
    for (const since of [undefined, ...minutes]) {
      for (const doneSince of [undefined, ...minutes]) {
        for (const pressed of [false, true]) {
          const options = {
            includeDone: true,
            pressed,
            ...(since === undefined ? {} : { since: 100 * HOUR + since * 60_000 }),
            ...(doneSince === undefined ? {} : { doneSince: 100 * HOUR + doneSince * 60_000 })
          }
          // Why: twice, so the second read is a cache hit cut in JS.
          for (let pass = 0; pass < 2; pass += 1) {
            expect(db.listInbox(options), JSON.stringify(options)).toEqual(listInbox(raw, options))
          }
        }
      }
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
    const titles = (query: { since: number; limit: number; oldestFirst?: boolean }) =>
      db.listJournal(query).map((row) => row.title)
    expect(titles({ since: base + 7 * 60_000, limit: 2 })).toEqual(['m55', 'm40'])
    expect(titles({ since: base + 31 * 60_000, limit: 10 })).toEqual(['m55', 'm40'])
    expect(titles({ since: base + 7 * 60_000, limit: 2, oldestFirst: true })).toEqual([
      'm10',
      'm30'
    ])
  })

  it('journal: a raw write by another connection shows on the next read', async () => {
    const { db, raw } = await setup()
    db.recordJournal([entry(100 * HOUR, 'one')])
    expect(db.listJournal()).toHaveLength(1)
    raw.db.exec('DELETE FROM journal')
    expect(db.listJournal()).toHaveLength(0)
  })
})
