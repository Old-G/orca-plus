// Custom build (pulse): the open database plus what every record module shares — one transaction
// per write, and an event appended inside it, so the feed never shows a change that rolled back.
import { randomUUID } from 'node:crypto'
import Database from '../../sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../sqlite/harden-database-files'
import type { PulseEntity } from '../../../shared/pulse-types'
import { emitPulseChanged } from './pulse-change-events'
import { migratePulseSchema } from './pulse-schema'
import { ensureChatEvents } from './pulse-chat-events'
import { INTAKE_TABLES } from './pulse-intake'
import { WORK_REVIEW_TABLE } from './pulse-work-review'
import { HEADQUARTERS_SCHEMA } from './pulse-headquarters-address'
import { ensureWorksTable } from './pulse-works-table'
import { WORK_STAGES_TABLE } from './pulse-work-stages'
import { journalChatEvent } from './pulse-chat-events-writers'
import type { HqJournalEntry } from '../../../shared/hq-journal'
import { watchPulseGeneration, type PulseGeneration } from './pulse-generation'

export type PulseClock = {
  now: () => number
  newId: () => string
}

export class PulseCore {
  readonly db: Database.Database
  readonly clock: PulseClock
  /** Custom build (pulse-read-cache): moves on every write to inbox/journal, by any connection. */
  readonly generation: PulseGeneration
  // Custom build (p1-perf): what the open transaction touched, so followers can skip writes they
  // do not read (a journal row every few seconds re-ran the whole journal sync).
  private touched = new Set<PulseEntity>()

  constructor(path: (string & {}) | ':memory:', clock: Partial<PulseClock> = {}) {
    this.clock = { now: clock.now ?? Date.now, newId: clock.newId ?? randomUUID }
    // Custom build (c6-input-lag): pulse changes its schema only in migratePulseSchema via `exec`,
    // which clears the statement cache, so its `SELECT *` reads can be cached; a 32 MB page cache
    // keeps the hot inbox/journal pages of a ~500 MB file in memory (default 8 MB).
    this.db = new Database(path, { cacheWildcardStatements: true })
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('cache_size = -32768')
    this.db.pragma('synchronous = NORMAL')
    this.db.pragma('busy_timeout = 5000')
    this.db.pragma('foreign_keys = ON')
    // Custom build (pulse-main-stalls): after a checkpoint resets the WAL, cut the file back to 64 MB
    // (a reader that pinned it on 14–15.12 left a 477 MB WAL behind).
    this.db.pragma('journal_size_limit = 67108864')
    try {
      migratePulseSchema(this.db)
      // Router v4 T2: the chat event log, a side table outside the version ladder (undo = DROP TABLE).
      ensureChatEvents(this.db)
      // hx-work-card T2: the work cards, a side table too (undo = DROP TABLE works).
      ensureWorksTable(this.db)
      this.db.exec(WORK_STAGES_TABLE)
      this.db.exec(HEADQUARTERS_SCHEMA + WORK_REVIEW_TABLE + INTAKE_TABLES)
      this.generation = watchPulseGeneration(this.db)
    } catch (error) {
      this.db.close()
      throw error
    }
    hardenSqliteDatabaseFiles(path)
  }

  /** Runs `write` in one IMMEDIATE transaction; a throw rolls back the record and its event. */
  transaction<T>(write: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    this.touched = new Set()
    let result: T
    try {
      result = write()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    // Why: followers hear only about writes that committed and changed something.
    if (this.touched.size > 0) {
      emitPulseChanged({ entities: this.touched })
    }
    return result
  }

  /** Call inside `transaction`. */
  emit(kind: string, entity: PulseEntity, entityId: string, payload: unknown): void {
    this.touched.add(entity)
    this.db
      .prepare('INSERT INTO events (at, kind, entity, entity_id, payload) VALUES (?, ?, ?, ?, ?)')
      .run(this.clock.now(), kind, entity, entityId, JSON.stringify(payload))
    // Router v4 T2: a confirmed handoff or a close in the journal is also a chat event.
    if (kind === 'journal.added') {
      journalChatEvent(this, payload as HqJournalEntry)
    }
  }

  close(): void {
    this.db.close()
  }
}
