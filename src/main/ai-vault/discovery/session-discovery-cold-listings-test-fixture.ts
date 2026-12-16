// Custom build (scan-reconcile-cold): shared fixture for the cold directory reconcile tests.
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SessionDiscoveryStatCache,
  type SessionCommittedStat
} from './session-discovery-stat-cache'
import { discoverFiles } from './session-scanner-discovery'

export const DAY_MS = 24 * 60 * 60_000
const BUCKETS = ['cold-a', 'cold-b', 'hot'] as const
const NAMES = ['1.jsonl', '2.jsonl', '3.jsonl'] as const

export type ColdFixture = Awaited<ReturnType<typeof createColdFixture>>

/** Three buckets of old transcripts; only `hot/1.jsonl` was written in the last day. */
export async function createColdFixture() {
  const root = await mkdtemp(join(tmpdir(), 'orca-cold-listings-'))
  const old = new Date(Date.now() - 2 * DAY_MS)
  const fresh = new Date(Date.now() - 60_000)
  for (const bucket of BUCKETS) {
    await mkdir(join(root, bucket))
    for (const name of NAMES) {
      const path = join(root, bucket, name)
      await writeFile(path, `{"n":"${name}"}\n`)
      const time = bucket === 'hot' && name === '1.jsonl' ? fresh : old
      await utimes(path, time, time)
    }
  }
  const settled = new Date(Date.now() - 60 * 60_000)
  for (const dir of [...BUCKETS, '.']) {
    await utimes(join(root, dir), settled, settled)
  }

  const committed = new Map<string, SessionCommittedStat>()
  const reads = { perDirectory: [] as string[], perPath: 0 }

  async function commitAll(): Promise<void> {
    for (const bucket of BUCKETS) {
      for (const name of NAMES) {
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
        reads.perPath += 1
        return committed.get(path)
      },
      (dir) => {
        reads.perDirectory.push(dir)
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

  /** A cache after a complete pass and one reuse pass: both cold buckets are now replayed. */
  async function warmCache(): Promise<SessionDiscoveryStatCache> {
    await commitAll()
    const cache = createCache()
    await walk(cache, false)
    await walk(cache, true)
    return cache
  }

  return {
    root,
    reads,
    commitAll,
    createCache,
    walk,
    warmCache,
    cleanup: () => rm(root, { recursive: true, force: true })
  }
}

export function sizeOf(
  discovery: Awaited<ReturnType<ColdFixture['walk']>>,
  path: string
): number | undefined {
  return discovery.files.find((file) => file.path === path)?.sizeBytes
}
