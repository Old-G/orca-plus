// Custom build (scanner-sqlite): status counts without a table scan per scanner pass.
import type SyncDatabase from '../../sqlite/sync-database'
import type { SessionSearchStateCounts } from './session-search-store-types'

type CountedState = Omit<SessionSearchStateCounts, 'messages'> & { messages: number | undefined }

/**
 * Aggregate file state, per-agent session, and message counts for status polls.
 * The GROUP BY scans read every files row (no state index), which cost ~190 ms per scanner pass
 * start on a large index. The last result is reused until a write lands: SQLite's total_changes()
 * counts every row this connection changed and data_version every other connection's commit, so
 * an unchanged pair proves the tables still hold the counted rows.
 */
export class SessionSearchStateCountsCache {
  private totalChangesStmt: ReturnType<SyncDatabase['prepare']> | null = null
  private cache: (CountedState & { key: string }) | null = null

  constructor(private readonly db: SyncDatabase) {}

  close(): void {
    this.totalChangesStmt = null
    this.cache = null
  }

  read(cachedMessages?: number): SessionSearchStateCounts {
    // A rollback rewinds neither counter, so counts seen inside a transaction are never cached.
    if (this.db.isTransaction) {
      return this.withMessages(this.readStateCounts(cachedMessages === undefined), cachedMessages)
    }
    const key = this.key()
    const cached = this.cache
    if (
      key === null ||
      cached === null ||
      cached.key !== key ||
      (cachedMessages === undefined && cached.messages === undefined)
    ) {
      const counted = this.readStateCounts(cachedMessages === undefined)
      this.cache = key === null ? null : { key, ...counted }
      return this.withMessages(counted, cachedMessages)
    }
    return this.withMessages(cached, cachedMessages)
  }

  private withMessages(
    counted: CountedState,
    cachedMessages: number | undefined
  ): SessionSearchStateCounts {
    return {
      current: counted.current,
      due: counted.due,
      failed: counted.failed,
      sessionsByAgent: { ...counted.sessionsByAgent },
      messages: cachedMessages !== undefined ? Math.max(0, cachedMessages) : (counted.messages ?? 0)
    }
  }

  /** Null when the write counters are unreadable; the caller then always queries. */
  private key(): string | null {
    try {
      this.totalChangesStmt ??= this.db.prepare('SELECT total_changes() AS n')
      const changes = this.totalChangesStmt.get()?.n
      const version = this.db.pragma('data_version', { simple: true })
      return typeof changes === 'number' || typeof changes === 'bigint'
        ? `${String(version)}:${String(changes)}`
        : null
    } catch {
      return null
    }
  }

  private readStateCounts(withMessages: boolean): CountedState {
    const sessionsByAgent: Record<string, number> = {}
    for (const row of this.db
      .prepare('SELECT agent, count(*) AS n FROM sessions GROUP BY agent')
      .all()) {
      if (typeof row.agent === 'string' && typeof row.n === 'number') {
        sessionsByAgent[row.agent] = row.n
      }
    }
    const counts: CountedState = {
      current: 0,
      due: 0,
      failed: 0,
      sessionsByAgent,
      messages: withMessages
        ? Number(this.db.prepare('SELECT count(*) AS n FROM messages').get()?.n ?? 0)
        : undefined
    }
    for (const row of this.db
      .prepare('SELECT state, count(*) AS n FROM files GROUP BY state')
      .all()) {
      if (row.state === 'current' || row.state === 'due' || row.state === 'failed') {
        counts[row.state] = Number(row.n)
      }
    }
    return counts
  }
}
