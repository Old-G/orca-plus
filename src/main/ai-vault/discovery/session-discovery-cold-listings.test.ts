// Custom build (scan-reconcile-cold): reconcile passes skip readdir of cold directories.
import { appendFile, mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as wslFs from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  COMMITTED_STATS_IN_SQL,
  committedStatsOfChildren,
  committedStatsRange
} from '../../ai-vault-search/storage/session-search-committed-stats'
import { COLD_DIRECTORY_RESTAT_PERIOD_MS } from './session-discovery-cold-listings'
import {
  SessionDiscoveryStatCache,
  type SessionCommittedStat
} from './session-discovery-stat-cache'
import { discoverFiles } from './session-scanner-discovery'

const DAY_MS = 24 * 60 * 60_000

describe('cold directory reconcile', () => {
  let root: string
  let committed: Map<string, SessionCommittedStat>
  let perDirectoryReads: string[]
  let perPathReads: number

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-cold-listings-'))
    const old = new Date(Date.now() - 2 * DAY_MS)
    const fresh = new Date(Date.now() - 60_000)
    for (const bucket of ['cold-a', 'cold-b', 'hot']) {
      await mkdir(join(root, bucket))
      for (const name of ['1.jsonl', '2.jsonl', '3.jsonl']) {
        const path = join(root, bucket, name)
        await writeFile(path, `{"n":"${name}"}\n`)
        const time = bucket === 'hot' && name === '1.jsonl' ? fresh : old
        await utimes(path, time, time)
      }
    }
    const settled = new Date(Date.now() - 60 * 60_000)
    for (const dir of ['cold-a', 'cold-b', 'hot', '.']) {
      await utimes(join(root, dir), settled, settled)
    }
    committed = new Map()
    perDirectoryReads = []
    perPathReads = 0
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  async function commitAll(): Promise<void> {
    for (const bucket of ['cold-a', 'cold-b', 'hot']) {
      for (const name of ['1.jsonl', '2.jsonl', '3.jsonl']) {
        const path = join(root, bucket, name)
        const info = await stat(path)
        committed.set(path, {
          mtimeMs: info.mtimeMs,
          sizeBytes: info.size,
          identity: { dev: info.dev, ino: info.ino }
        })
      }
    }
  }

  function createCache(): SessionDiscoveryStatCache {
    return new SessionDiscoveryStatCache(
      (path) => {
        perPathReads += 1
        return committed.get(path)
      },
      (dir) => {
        perDirectoryReads.push(dir)
        return new Map([...committed].filter(([path]) => path.startsWith(join(dir, '/'))))
      }
    )
  }

  async function walk(cache: SessionDiscoveryStatCache, reuse: boolean, end = true) {
    cache.beginPass(Date.now() - DAY_MS, reuse)
    const discovery = await discoverFiles({
      rootDir: root,
      limit: 1000,
      agent: 'claude',
      issues: [],
      extensions: ['.jsonl'],
      statCache: cache
    })
    if (end) {
      cache.endPass()
    }
    return discovery
  }

  function sizeOf(discovery: Awaited<ReturnType<typeof walk>>, path: string) {
    return discovery.files.find((file) => file.path === path)?.sizeBytes
  }

  it('lists only the hot directory once the others are cold, with one stat read per directory', async () => {
    await commitAll()
    const cache = createCache()
    await walk(cache, false)
    await walk(cache, true)
    const readdir = vi.spyOn(wslFs, 'wslGatedReaddir')
    perDirectoryReads = []

    const third = await walk(cache, true)

    expect(readdir.mock.calls.map(([path]) => path)).toEqual([join(root, 'hot')])
    expect(third.files).toHaveLength(9)
    // Committed rows are read once per listed directory, never once per file.
    expect(perDirectoryReads).toEqual([join(root, 'hot')])
    expect(perPathReads).toBe(0)
  })

  it('notices an append to a hot file and a new file in a cold directory on the next pass', async () => {
    await commitAll()
    const cache = createCache()
    await walk(cache, false)
    await walk(cache, true)
    const hotFile = join(root, 'hot', '1.jsonl')
    const before = (await stat(hotFile)).size
    await appendFile(hotFile, '{"n":"more"}\n')
    const added = join(root, 'cold-a', '4.jsonl')
    await writeFile(added, '{"n":"4"}\n')
    const readdir = vi.spyOn(wslFs, 'wslGatedReaddir')

    const next = await walk(cache, true)

    expect(sizeOf(next, hotFile)).toBeGreaterThan(before)
    expect(next.files.map((file) => file.path)).toContain(added)
    expect(readdir.mock.calls.map(([path]) => path).sort()).toEqual(
      [join(root, 'cold-a'), join(root, 'hot')].sort()
    )
  })

  it('restats a cold directory within its restat period to catch an append to an old file', async () => {
    await commitAll()
    const cache = createCache()
    await walk(cache, false)
    await walk(cache, true)
    const oldFile = join(root, 'cold-b', '2.jsonl')
    const before = (await stat(oldFile)).size
    await appendFile(oldFile, '{"n":"resumed"}\n')

    // An append leaves the directory mtime alone; the period restat is what sees it.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + COLD_DIRECTORY_RESTAT_PERIOD_MS + 1_000)
    const restat = await walk(cache, true)
    expect(sizeOf(restat, oldFile)).toBeGreaterThan(before)

    // The fresh file made the directory hot, so it is listed on every pass from now on.
    const readdir = vi.spyOn(wslFs, 'wslGatedReaddir')
    await walk(cache, true)
    expect(readdir.mock.calls.map(([path]) => path).sort()).toEqual(
      [join(root, 'cold-b'), join(root, 'hot')].sort()
    )
  })

  it('reads cold directories from disk on a complete restat', async () => {
    await commitAll()
    const cache = createCache()
    await walk(cache, false)
    await walk(cache, true)
    const oldFile = join(root, 'cold-a', '3.jsonl')
    const before = (await stat(oldFile)).size
    await appendFile(oldFile, '{"n":"resumed"}\n')

    // A wait for a current index must not be answered from a replayed listing.
    const full = await walk(cache, false)

    expect(sizeOf(full, oldFile)).toBeGreaterThan(before)
  })

  it('does not make directories cold from a pass that never finished', async () => {
    await commitAll()
    const cache = createCache()
    await walk(cache, false, false)
    const readdir = vi.spyOn(wslFs, 'wslGatedReaddir')

    await walk(cache, true)

    expect(readdir).toHaveBeenCalledTimes(4)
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
