// Custom build (scanner-sqlite): moved out of session-search-retention-delete.ts to stay under max-lines.
import { reportSessionSearchBackgroundError } from '../session-search-trace'
import { setImmediate as yieldToEventLoop, setTimeout as delay } from 'node:timers/promises'
import type SyncDatabase from '../../sqlite/sync-database'
import {
  compactSessionSearchIndex,
  sessionSearchIndexCompactionDue
} from './session-search-index-compaction'
import {
  drainOrphanedMessages,
  drainOrphanedSessionMessages,
  reclaimFreePages
} from './session-search-retention-delete'

// Rest three times each merge step's work so a long first compaction yields the disk and the worker.
const COMPACTION_REST_PER_WORK = 3

/** Owns targeted reclamation; missing parents remain the durable recovery record. */
export class SessionSearchOrphanCleanup {
  private draining = false
  private recoveryRequested = false
  // Custom build (scanner-sqlite): a sweep still returns pages that inline deletes freed.
  private reclaimRequested = false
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

  /** Custom build (scanner-sqlite): per-sweep upkeep — retry failed drains, return free pages. */
  sweep(): void {
    if (this.closed()) {
      return
    }
    this.reclaimRequested = true
    if (this.draining) {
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
      try {
        await drainOrphanedSessionMessages(
          this.db,
          sessionRowId,
          () => this.closed(),
          undefined,
          this.onMessagesChanged
        )
      } catch (error) {
        // Custom build (scanner-sqlite): no owner scan finds it later, so the next sweep retries it.
        if (!this.closed()) {
          this.orphanedSessions.add(sessionRowId)
        }
        throw error
      }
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
        if (this.reclaimRequested && !this.closed()) {
          this.reclaimRequested = false
          reclaimFreePages(this.db)
        }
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
