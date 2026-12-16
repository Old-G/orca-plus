// Custom build (scan-reconcile-cold): perf contract for PR #238. The 60 s reconcile pass
// read every one of ~22k transcript directories and ran one committed-stat query per file;
// cold directories are now replayed and committed stats are read once per listed directory.
import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as wslFs from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { COLD_DIRECTORY_RESTAT_PERIOD_MS } from './session-discovery-cold-listings'
import { createColdFixture, type ColdFixture } from './session-discovery-cold-listings-test-fixture'

describe('cold directory reconcile work', () => {
  let fixture: ColdFixture

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now())
    fixture = await createColdFixture()
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await fixture.cleanup()
  })

  function listedDirectories(readdir: { mock: { calls: unknown[][] } }): string[] {
    return readdir.mock.calls.map(([path]) => String(path)).sort()
  }

  it('lists only the hot directory once the others are cold, with one stat read per directory', async () => {
    const cache = await fixture.warmCache()
    const readdir = vi.spyOn(wslFs, 'wslGatedReaddir')
    fixture.reads.perDirectory.length = 0

    const third = await fixture.walk(cache, true)

    expect(listedDirectories(readdir)).toEqual([join(fixture.root, 'hot')])
    expect(third.files).toHaveLength(9)
    expect(fixture.reads.perDirectory).toEqual([join(fixture.root, 'hot')])
    expect(fixture.reads.perPath).toBe(0)
  })

  it('lists a cold directory again once a new file changes its mtime', async () => {
    const cache = await fixture.warmCache()
    await writeFile(join(fixture.root, 'cold-a', '4.jsonl'), '{"n":"4"}\n')
    const readdir = vi.spyOn(wslFs, 'wslGatedReaddir')

    await fixture.walk(cache, true)

    expect(listedDirectories(readdir)).toEqual(
      [join(fixture.root, 'cold-a'), join(fixture.root, 'hot')].sort()
    )
  })

  it('lists a directory on every pass after a restat found a fresh append in it', async () => {
    const cache = await fixture.warmCache()
    await appendFile(join(fixture.root, 'cold-b', '2.jsonl'), '{"n":"resumed"}\n')
    vi.setSystemTime(Date.now() + COLD_DIRECTORY_RESTAT_PERIOD_MS + 1_000)
    await fixture.walk(cache, true)
    const readdir = vi.spyOn(wslFs, 'wslGatedReaddir')

    await fixture.walk(cache, true)

    expect(listedDirectories(readdir)).toEqual(
      [join(fixture.root, 'cold-b'), join(fixture.root, 'hot')].sort()
    )
  })

  it('does not make directories cold from a pass that never finished', async () => {
    await fixture.commitAll()
    const cache = fixture.createCache()
    await fixture.walk(cache, false, false)
    const readdir = vi.spyOn(wslFs, 'wslGatedReaddir')

    await fixture.walk(cache, true)

    expect(readdir).toHaveBeenCalledTimes(4)
  })
})
