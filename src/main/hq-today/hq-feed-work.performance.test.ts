// Perf contract for #224 (pulse-main-stalls, 15.12): HQ's feed ran `git log --branches` in every repo
// every five minutes (~700 git runs an hour); now only where the branch refs moved, and hourly.
import { describe, expect, it } from 'vitest'
import { HQ_FEED_COMMITS_FULL_READ_MS, createHqFeedCommitReader } from './hq-feed-work'

const NOW = Date.parse('2026-10-17T12:00:00Z')

describe('HQ feed git runs', () => {
  it('runs git log only for repos whose branches moved, and every repo once an hour', async () => {
    const logged: string[] = []
    const stamps = new Map<string, string | null>([
      ['/a', 'a1'],
      ['/b', 'b1'],
      ['/c', null]
    ])
    let now = NOW
    let failB = false
    const read = createHqFeedCommitReader({
      log: async (cwd) => {
        logged.push(cwd)
        if (cwd === '/b' && failB) {
          throw new Error('index.lock')
        }
        return `h${cwd}\x1f1760700000\x1fOwner\x1fwork in ${cwd}\n`
      },
      refsStamp: async (cwd) => stamps.get(cwd) ?? null,
      now: () => now
    })
    const projects = [
      { path: '/a', name: 'a' },
      { path: '/b', name: 'b' },
      { path: '/c', name: 'c' }
    ]
    expect((await read(projects)).map((commit) => commit.project)).toEqual(['a', 'b', 'c'])
    now += 5 * 60_000
    logged.length = 0
    // Unchanged refs cost no git run but keep their commits, in project order; a repo whose
    // stamp cannot be read is read as before.
    expect((await read(projects)).map((commit) => commit.project)).toEqual(['a', 'b', 'c'])
    expect(logged).toEqual(['/c'])
    stamps.set('/a', 'a2')
    stamps.set('/b', 'b2')
    failB = true
    logged.length = 0
    expect((await read(projects)).map((commit) => commit.project)).toEqual(['a', 'c'])
    expect(logged).toEqual(['/a', '/b', '/c'])
    // A failed read is tried again on the next pass, not skipped for the hour.
    failB = false
    logged.length = 0
    await read(projects)
    expect(logged).toEqual(['/b', '/c'])
    now += HQ_FEED_COMMITS_FULL_READ_MS
    logged.length = 0
    await read(projects)
    expect(logged).toEqual(['/a', '/b', '/c'])
  })
})
