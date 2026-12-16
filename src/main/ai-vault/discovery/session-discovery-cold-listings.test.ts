// Custom build (scan-reconcile-cold): reconcile passes skip readdir of cold directories.
import { appendFile, stat, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COMMITTED_STATS_IN_SQL,
  committedStatsOfChildren,
  committedStatsRange
} from '../../ai-vault-search/storage/session-search-committed-stats'
import { COLD_DIRECTORY_RESTAT_PERIOD_MS } from './session-discovery-cold-listings'
import {
  createColdFixture,
  sizeOf,
  type ColdFixture
} from './session-discovery-cold-listings-test-fixture'

describe('cold directory reconcile', () => {
  let fixture: ColdFixture

  beforeEach(async () => {
    // Frozen so no pass crosses a directory's path-specific restat boundary by accident.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now())
    fixture = await createColdFixture()
  })

  afterEach(async () => {
    vi.useRealTimers()
    await fixture.cleanup()
  })

  it('notices an append to a hot file and a new file in a cold directory on the next pass', async () => {
    const cache = await fixture.warmCache()
    const hotFile = join(fixture.root, 'hot', '1.jsonl')
    const before = (await stat(hotFile)).size
    await appendFile(hotFile, '{"n":"more"}\n')
    const added = join(fixture.root, 'cold-a', '4.jsonl')
    await writeFile(added, '{"n":"4"}\n')

    const next = await fixture.walk(cache, true)

    expect(sizeOf(next, hotFile)).toBeGreaterThan(before)
    expect(next.files.map((file) => file.path)).toContain(added)
    expect(next.files).toHaveLength(10)
  })

  it('restats a cold directory within its restat period to catch an append to an old file', async () => {
    const cache = await fixture.warmCache()
    const oldFile = join(fixture.root, 'cold-b', '2.jsonl')
    const before = (await stat(oldFile)).size
    await appendFile(oldFile, '{"n":"resumed"}\n')

    // An append leaves the directory mtime alone; the period restat is what sees it.
    vi.setSystemTime(Date.now() + COLD_DIRECTORY_RESTAT_PERIOD_MS + 1_000)
    const restat = await fixture.walk(cache, true)

    expect(sizeOf(restat, oldFile)).toBeGreaterThan(before)
  })

  it('reads cold directories from disk on a complete restat', async () => {
    const cache = await fixture.warmCache()
    const oldFile = join(fixture.root, 'cold-a', '3.jsonl')
    const before = (await stat(oldFile)).size
    await appendFile(oldFile, '{"n":"resumed"}\n')

    // A wait for a current index must not be answered from a replayed listing.
    const full = await fixture.walk(cache, false)

    expect(sizeOf(full, oldFile)).toBeGreaterThan(before)
  })
})

describe('committed stats of one directory', () => {
  it('reads direct children of a directory in one range query', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(`CREATE TABLE files (path TEXT PRIMARY KEY, mtime_ms REAL, size_bytes INTEGER,
      byte_offset INTEGER, state TEXT, dev INTEGER, ino INTEGER)`)
    const base = join(sep, 'Users', 'me', 'p')
    const dir = join(base, 'a')
    const child = join(dir, '1.jsonl')
    const insert = db.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?)')
    insert.run(child, 10, 5, 5, 'current', 1, 11)
    insert.run(join(dir, '2.jsonl'), 20, 6, 3, 'current', 1, 12)
    insert.run(join(dir, 'sub', '3.jsonl'), 30, 7, 7, 'current', 1, 13)
    insert.run(join(base, 'a-b', '4.jsonl'), 40, 8, 8, 'current', 1, 14)
    insert.run(join(base, 'a0', '5.jsonl'), 50, 9, 9, 'current', 1, 15)
    insert.run(join(dir, '6.jsonl'), 60, 9, 9, 'deleted', 1, 16)

    const rows = db.prepare(COMMITTED_STATS_IN_SQL).all(...committedStatsRange(dir))
    const stats = committedStatsOfChildren(dir, rows)

    expect([...stats.keys()]).toEqual([child])
    expect(stats.get(child)).toEqual({ mtimeMs: 10, sizeBytes: 5, identity: { dev: 1, ino: 11 } })
    db.close()
  })
})
