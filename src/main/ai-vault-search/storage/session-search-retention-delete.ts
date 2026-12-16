import { reportSessionSearchBackgroundError, traceSessionSearch } from '../session-search-trace'
import { setImmediate as yieldToEventLoop, setTimeout as delay } from 'node:timers/promises'
import type SyncDatabase from '../../sqlite/sync-database'
import { deleteSearchMessages } from './session-search-message-rows'
import { readIndexGeneration, recordIndexMaintenance } from './session-search-index-generation'
import {
  compactSessionSearchIndex,
  recordSessionSearchDeletedRows,
  sessionSearchIndexCompactionDue
} from './session-search-index-compaction'

export const RETENTION_DELETE_ROWS_PER_STEP = 256
// Reclaim freed pages incrementally to avoid a long vacuum after the purge.
const RECLAIM_PAGES_PER_STEP = 2000
// FTS merges free pages constantly and later writes reuse them; moving them each drain only churns the file.
const RECLAIM_FREE_PAGE_SHARE = 0.25
// Rest three times each merge step's work so a long first compaction yields the disk and the worker.
const COMPACTION_REST_PER_WORK = 3

type ExpiredFile = { path: string; mtime_ms: number; row_id: number }

function expiredFilePage(db: SyncDatabase, cutoffMs: number, after?: ExpiredFile): ExpiredFile[] {
  if (!after) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: files defines path/mtime_ms; rowid is SQLite's numeric row key.
    return db
      .prepare(
        `SELECT path,mtime_ms,rowid AS row_id FROM files WHERE mtime_ms < ?
         ORDER BY mtime_ms,rowid LIMIT ?`
      )
      .all(cutoffMs, RETENTION_DELETE_ROWS_PER_STEP) as ExpiredFile[]
  }
  // Split ties so SQLite seeks by both index keys instead of filtering the equal-time prefix.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This projection reads the same schema-defined columns as the first page.
  const page = db
    .prepare(
      `SELECT path,mtime_ms,rowid AS row_id FROM files WHERE mtime_ms = ? AND rowid > ?
       ORDER BY rowid LIMIT ?`
    )
    .all(after.mtime_ms, after.row_id, RETENTION_DELETE_ROWS_PER_STEP) as ExpiredFile[]
  if (page.length < RETENTION_DELETE_ROWS_PER_STEP) {
    page.push(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This projection reads the same schema-defined columns as the first page.
      ...(db
        .prepare(
          `SELECT path,mtime_ms,rowid AS row_id FROM files WHERE mtime_ms > ? AND mtime_ms < ?
           ORDER BY mtime_ms,rowid LIMIT ?`
        )
        .all(
          after.mtime_ms,
          cutoffMs,
          RETENTION_DELETE_ROWS_PER_STEP - page.length
        ) as ExpiredFile[])
    )
  }
  return page
}

/** Hide expired sessions atomically, then reclaim their unreachable messages in bounded transactions. */
export async function deleteExpiredSearchFiles(
  db: SyncDatabase,
  cutoffMs: number | null,
  closed: () => boolean,
  yieldStep: () => Promise<void> = yieldToEventLoop,
  onMessagesChanged: (delta: number) => void = () => undefined,
  reclaim = true,
  // Custom build (scanner-sqlite): callers drain exactly the sessions this purge removed.
  onSessionsDeleted: (sessionRowIds: readonly number[]) => void = () => undefined
): Promise<void> {
  const deletedSessions: number[] = []
  if (cutoffMs !== null) {
    const selectExpiredFile = db.prepare(
      'SELECT session_row_id FROM files WHERE path = ? AND mtime_ms < ?'
    )
    const deleteSession = db.prepare('DELETE FROM sessions WHERE id = ?')
    const deleteFile = db.prepare('DELETE FROM files WHERE path = ?')
    let after: ExpiredFile | undefined
    while (!closed()) {
      const expired = expiredFilePage(db, cutoffMs, after)
      if (!expired.length) {
        break
      }
      after = expired.at(-1)
      await yieldStep()
      if (closed()) {
        return
      }
      // Batch each page into one write transaction; FTS orphan draining runs incrementally afterward.
      const pageSessions: number[] = []
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const { path } of expired) {
          // Recheck expiry under the write lock in case a read refreshed this file after the initial scan.
          const file = selectExpiredFile.get(path, cutoffMs)
          if (file) {
            const sessionRowId = file.session_row_id
            deleteSession.run(sessionRowId ?? null)
            // A parent already gone still leaves its messages to drain.
            if (sessionRowId !== null && sessionRowId !== undefined) {
              pageSessions.push(Number(sessionRowId))
            }
            deleteFile.run(path)
          }
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      if (pageSessions.length > 0) {
        deletedSessions.push(...pageSessions)
        onSessionsDeleted(pageSessions)
      }
    }
  }
  if (reclaim && !closed()) {
    // Only the sessions removed above can have lost their parent; an unchanged index drains nothing.
    for (const sessionRowId of deletedSessions) {
      await drainOrphanedSessionMessages(db, sessionRowId, closed, yieldStep, onMessagesChanged)
    }
    if (deletedSessions.length > 0 && !closed()) {
      reclaimFreePages(db)
    }
  }
}

// Custom build (scanner-sqlite): one statement walks up to this many distinct message owners.
const OWNER_PAGE_SIZE = 4096
// A recursive MIN seek is a loose index scan over messages_session: one seek per owner instead of
// reading every message entry, and one statement per page instead of two per session.
const OWNER_PAGE_SQL = `WITH RECURSIVE owners(id, n) AS (
    SELECT (SELECT MIN(session_row_id) FROM messages WHERE session_row_id > ?), 1
    UNION ALL
    SELECT (SELECT MIN(session_row_id) FROM messages WHERE session_row_id > owners.id), n + 1
    FROM owners WHERE owners.id IS NOT NULL AND n < ?
  )
  SELECT id, EXISTS(SELECT 1 FROM sessions WHERE sessions.id = owners.id) AS live
  FROM owners WHERE id IS NOT NULL`

/** Drain orphaned rows left by retention, replacement, or interruption; the rows record unfinished work. */
export async function drainOrphanedMessages(
  db: SyncDatabase,
  closed: () => boolean,
  yieldStep: () => Promise<void> = yieldToEventLoop,
  onMessagesChanged: (delta: number) => void = () => undefined
): Promise<void> {
  let after = 0
  const ownerPage = db.prepare(OWNER_PAGE_SQL)
  while (!closed()) {
    const owners = ownerPage.all(after, OWNER_PAGE_SIZE)
    if (owners.length === 0) {
      break
    }
    after = Number(owners.at(-1)?.id)
    for (const owner of owners) {
      if (closed()) {
        return
      }
      if (!owner.live) {
        await drainOrphanedSessionMessages(
          db,
          Number(owner.id),
          closed,
          yieldStep,
          onMessagesChanged
        )
      }
    }
    if (owners.length < OWNER_PAGE_SIZE) {
      break
    }
    await yieldStep()
  }
  // removeFile may free pages even when this drain has no orphaned messages.
  if (!closed()) {
    reclaimFreePages(db)
  }
}

/** The missing parent is durable recovery state; normal writers never reuse its AUTOINCREMENT ID. */
export async function drainOrphanedSessionMessages(
  db: SyncDatabase,
  sessionRowId: number,
  closed: () => boolean,
  yieldStep: () => Promise<void> = yieldToEventLoop,
  onMessagesChanged: (delta: number) => void = () => undefined
): Promise<void> {
  let deleted = RETENTION_DELETE_ROWS_PER_STEP
  while (deleted === RETENTION_DELETE_ROWS_PER_STEP && !closed()) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const before = readIndexGeneration(db)
      deleted = traceSessionSearch('drain', () =>
        deleteSearchMessages(db, sessionRowId, RETENTION_DELETE_ROWS_PER_STEP)
      )
      recordSessionSearchDeletedRows(db, deleted)
      recordIndexMaintenance(db, before)
      db.exec('COMMIT')
      onMessagesChanged(-deleted)
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    reclaimFreePages(db)
    await yieldStep()
  }
}

function reclaimFreePages(db: SyncDatabase): void {
  const free = Number(db.pragma('freelist_count', { simple: true }))
  if (free > Number(db.pragma('page_count', { simple: true })) * RECLAIM_FREE_PAGE_SHARE) {
    traceSessionSearch('vacuum', () => db.pragma(`incremental_vacuum(${RECLAIM_PAGES_PER_STEP})`))
  }
}

/** Owns targeted reclamation; missing parents remain the durable recovery record. */
export class SessionSearchOrphanCleanup {
  private draining = false
  private recoveryRequested = false
  private readonly orphanedSessions = new Set<number>()
  private readonly restAbort = new AbortController()
  private readonly rest: (workMs: number) => Promise<void>

  constructor(
    private readonly db: SyncDatabase,
    private readonly closed: () => boolean,
    private readonly onMessagesChanged: (delta: number) => void,
    private readonly onError: (error: unknown) => void,
    rest?: (workMs: number) => Promise<void>
  ) {
    this.rest =
      rest ??
      ((workMs) =>
        delay(workMs * COMPACTION_REST_PER_WORK, undefined, {
          signal: this.restAbort.signal,
          ref: false
        }).catch(() => undefined))
  }

  request(sessionRowId?: number): void {
    if (this.closed()) {
      return
    }
    if (sessionRowId === undefined) {
      this.recoveryRequested = true
    } else {
      this.orphanedSessions.add(sessionRowId)
    }
    if (this.draining) {
      return
    }
    this.draining = true
    void this.runOrphanDrain()
  }

  /** Deletes that orphan nothing, such as a removed file, can still make compaction due. */
  checkCompaction(): void {
    if (this.closed() || this.draining) {
      return
    }
    this.draining = true
    void this.runOrphanDrain()
  }

  private async drainKnownOrphans(): Promise<void> {
    // A finite snapshot lets recovery advance even when replacements keep arriving.
    for (const sessionRowId of Array.from(this.orphanedSessions)) {
      if (this.closed()) {
        return
      }
      this.orphanedSessions.delete(sessionRowId)
      await drainOrphanedSessionMessages(
        this.db,
        sessionRowId,
        () => this.closed(),
        undefined,
        this.onMessagesChanged
      )
    }
  }

  private async drainRequested(): Promise<void> {
    while (!this.closed() && (this.recoveryRequested || this.orphanedSessions.size > 0)) {
      await this.drainKnownOrphans()
      if (this.recoveryRequested && !this.closed()) {
        this.recoveryRequested = false
        await drainOrphanedMessages(
          this.db,
          () => this.closed(),
          async () => {
            await yieldToEventLoop()
            await this.drainKnownOrphans()
          },
          this.onMessagesChanged
        )
      }
    }
  }

  private async runOrphanDrain(): Promise<void> {
    try {
      // A microtask would still run cleanup before the awaiting writer/open reply.
      await yieldToEventLoop()
      for (;;) {
        await this.drainRequested()
        if (this.closed() || !sessionSearchIndexCompactionDue(this.db)) {
          break
        }
        // Replacements and retention sweeps keep arriving during a long first compaction.
        await compactSessionSearchIndex(
          this.db,
          () => this.closed(),
          async (workMs) => {
            await this.rest(workMs)
            await this.drainRequested()
          }
        )
      }
    } catch (error) {
      if (!this.closed()) {
        reportSessionSearchBackgroundError(this.onError, error)
      }
    } finally {
      this.draining = false
    }
  }

  close(): void {
    this.restAbort.abort()
    this.orphanedSessions.clear()
  }
}
