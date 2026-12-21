import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { HqJournalInput } from '../../../shared/hq-journal'
import { PulseDb, pulseDbPath } from './pulse-db'

const DAY = 86_400_000
let dir = ''
let db: PulseDb | null = null

afterEach(async () => {
  db?.close()
  await rm(dir, { recursive: true, force: true })
})

const journal = (key: string, status: 'open' | 'done', at: number): HqJournalInput => ({
  workspace: 'acme',
  kind: 'chat.report',
  project: 'acme-api',
  address: null,
  sessionId: null,
  personId: null,
  title: `report ${key}`,
  needs: 'nobody',
  replyTo: null,
  refKind: null,
  refId: null,
  source: 'chat-finished',
  dedupeKey: key,
  status,
  at
})

it('prunes pulse rows older than 30 days, never open cards, open waitings or the newest handled card', async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-pulse-retention-'))
  let now = 1_000 * DAY
  let id = 0
  db = new PulseDb(pulseDbPath(dir), { now: () => now, newId: () => `id-${++id}` })
  const card = (key: string) =>
    db!.addInboxItem({ kind: 'agent-finished', title: key, dedupeKey: key }).record
  const openCard = card('open')
  const goneCard = card('gone')
  db.markInboxDone(goneCard.id, 'gone')
  const handledOld = card('handled')
  db.markInboxDone(handledOld.id, 'seen')
  now += 1
  const handledNew = card('handled')
  db.markInboxDone(handledNew.id, 'seen')
  const waiting = db.addWaiting({ direction: 'on-them', title: 'Ann: contract', source: 'agent' })
  db.recordJournal([
    journal('old-done', 'done', now),
    journal('old-open', 'open', now),
    { ...journal('old-handoff', 'done', now), kind: 'session.handoff' }
  ])

  now += 40 * DAY
  const freshCard = card('fresh')
  db.markInboxDone(freshCard.id, 'seen')
  const backups: string[] = []
  const prune = () =>
    db!.retention.prune({
      now,
      backupPath: () => (backups.push(join(dir, `backup-${backups.length}.db`)), backups.at(-1)!),
      pause: async () => {}
    })

  const first = await prune()
  expect(first).toMatchObject({ inbox: 2, journal: 1, first: true })
  expect(backups).toHaveLength(1)
  expect(existsSync(backups[0]!)).toBe(true)
  const left = db.listInbox({ includeDone: true, kind: 'agent-finished' }).map((item) => item.id)
  expect(left.sort()).toEqual([openCard.id, handledNew.id, freshCard.id].sort())
  expect(
    db
      .listJournal({})
      .map((entry) => entry.dedupeKey)
      .sort()
  ).toEqual(['old-handoff', 'old-open'])
  const kept = new Set(db.listEventsSince(0).map((event) => event.entityId))
  expect(kept.has(openCard.id) && kept.has(waiting.id) && kept.has(freshCard.id)).toBe(true)
  expect(kept.has(goneCard.id) || kept.has(handledOld.id)).toBe(false)

  expect(db.retention.vacuumOwed()).toBe(true)
  db.retention.vacuum(now)
  expect(db.retention.vacuumOwed()).toBe(false)
  const second = await prune()
  expect(second).toEqual({ events: 0, inbox: 0, journal: 0, first: false })
  expect(backups).toHaveLength(1)
})
