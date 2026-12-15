import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PulseDb, pulseDbPath } from './pulse-db'
import * as inbox from './pulse-inbox'

// Perf contract for #225: the minute pollers read SQLite only after a write.
vi.mock('./pulse-inbox', async (original) => {
  const actual = await original<typeof inbox>()
  return { ...actual, listInbox: vi.fn(actual.listInbox) }
})

const HOUR = 60 * 60 * 1000
const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('pulse read cache performance', () => {
  it('a poller asking every minute for the last hour reads the inbox once until a write', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-pulse-cache-perf-'))
    directories.push(directory)
    const clock = { at: 100 * HOUR }
    const db = new PulseDb(pulseDbPath(directory), { now: () => clock.at })
    try {
      db.addInboxItem({ kind: 'test', title: 'one' })
      const reads = vi.mocked(inbox.listInbox)
      reads.mockClear()
      for (let minute = 1; minute <= 5; minute += 1) {
        clock.at = 100 * HOUR + minute * 60_000
        expect(db.listInbox({ includeDone: true, since: clock.at - HOUR })).toHaveLength(1)
      }
      expect(reads).toHaveBeenCalledTimes(1)
      db.addInboxItem({ kind: 'test', title: 'two' })
      expect(db.listInbox({ includeDone: true, since: clock.at - HOUR })).toHaveLength(2)
      expect(reads).toHaveBeenCalledTimes(2)
    } finally {
      db.close()
    }
  })

  // Custom build (pulse-cache-kinds): the ledger shadow reads three quiet kinds every minute while
  // agent-finished cards arrive every few seconds; the whole-table generation made every poll a miss.
  it('a poller of some kinds reads the inbox once while other kinds are written', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-pulse-cache-perf-'))
    directories.push(directory)
    const clock = { at: 100 * HOUR }
    const db = new PulseDb(pulseDbPath(directory), { now: () => clock.at })
    try {
      db.addInboxItem({ kind: 'hq-intake', title: 'letter' })
      const reads = vi.mocked(inbox.listInbox)
      reads.mockClear()
      const poll = () =>
        db.listInbox({
          includeDone: true,
          since: clock.at - 24 * HOUR,
          kinds: ['hq-intake', 'slack-request']
        })
      for (let minute = 1; minute <= 5; minute += 1) {
        clock.at = 100 * HOUR + minute * 60_000
        db.addInboxItem({ kind: 'agent-finished', title: `done ${minute}` })
        expect(poll().map((item) => item.title)).toEqual(['letter'])
      }
      expect(reads).toHaveBeenCalledTimes(1)
      db.addInboxItem({ kind: 'slack-request', title: 'ask' })
      expect(poll().map((item) => item.title)).toEqual(['ask', 'letter'])
      expect(reads).toHaveBeenCalledTimes(2)
    } finally {
      db.close()
    }
  })
})
