import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import Database from '../../../sqlite/sync-database'
import { PulseDb } from '../pulse-db'
import { PulseReadWorkerClient } from './pulse-read-worker-client'
import { closePulseReadDb, handlePulseReadRequest } from './pulse-read-worker-entry'

describe('pulse read worker', () => {
  let dir: string
  let path: string
  let db: PulseDb
  let client: PulseReadWorkerClient | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pulse-read-worker-'))
    path = join(dir, 'pulse.db')
    db = new PulseDb(path)
    db.addInboxItem({ kind: 'hq-intake', title: 'open' })
    db.markInboxDone(db.addInboxItem({ kind: 'hq-intake', title: 'done' }).record.id, 'Send')
    db.addDraft({ kind: 'message', body: 'hi', source: 'agent' })
  })

  afterEach(() => {
    client?.dispose()
    client = undefined
    closePulseReadDb()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads pulse off the main thread: same rows, and a writer holding the file does not stall it', async () => {
    const worker = inProcessWorker(handlePulseReadRequest)
    const onMain = () => {
      throw new Error('read fell back to main')
    }
    client = new PulseReadWorkerClient(() => path, onMain, worker.factory)

    expect(await client.listInbox()).toEqual(db.listInbox())
    expect(await client.listInbox({ includeDone: true })).toEqual(
      db.listInbox({ includeDone: true })
    )
    expect(await client.listDrafts('pending')).toEqual(db.listDrafts('pending'))

    const writer = new Database(path)
    try {
      writer.exec('BEGIN IMMEDIATE')
      writer.exec('DELETE FROM drafts')
      // Why: WAL readers see the last commit, so the open write neither blocks nor leaks into a read.
      expect(await client.listDrafts('pending')).toHaveLength(1)
      writer.exec('ROLLBACK')
    } finally {
      writer.close()
    }
    expect(worker.controls.spawned).toBe(1)
  })

  it('answers on main when the worker cannot', async () => {
    const worker = inProcessWorker(handlePulseReadRequest)
    worker.controls.crashesOn = () => true
    client = new PulseReadWorkerClient(
      () => path,
      () => db,
      worker.factory
    )
    expect(await client.listInbox()).toEqual(db.listInbox())
  })
})
