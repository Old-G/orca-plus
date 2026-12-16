// Custom build (scanner-sqlite): status counts and orphan drain stay off the database when nothing changed.
import { expect, it, vi } from 'vitest'
import type SyncDatabase from '../../sqlite/sync-database'
import { drainOrphanedMessages } from './session-search-retention-delete'
import { openSessionSearchIndexFile } from './session-search-index-test-fixture'
import { SessionSearchStore } from './session-search-store'

function seed(db: SyncDatabase, id: number, rows: number, mtime: number, agent = 'claude'): void {
  db.prepare(
    `INSERT INTO sessions(id,agent,session_id,file_path,title,cwd,cwd_key,resume_command)
    VALUES (?, ?, ?, ?, 'synthetic', '/Users/me', '/Users/me', '')`
  ).run(id, agent, String(id), String(id))
  db.prepare('INSERT INTO files(path,byte_offset,mtime_ms,session_row_id) VALUES (?,1,?,?)').run(
    String(id),
    mtime,
    id
  )
  for (let i = 0; i < rows; i++) {
    db.prepare("INSERT INTO messages(session_row_id,role) VALUES (?,'user')").run(id)
  }
}

function direct(db: SyncDatabase) {
  const n = (sql: string) => Number(db.prepare(sql).get()?.n ?? 0)
  const byAgent: Record<string, number> = {}
  for (const row of db.prepare('SELECT agent, count(*) AS n FROM sessions GROUP BY agent').all()) {
    byAgent[String(row.agent)] = Number(row.n)
  }
  return {
    current: n("SELECT count(*) AS n FROM files WHERE state = 'current'"),
    due: n("SELECT count(*) AS n FROM files WHERE state = 'due'"),
    failed: n("SELECT count(*) AS n FROM files WHERE state = 'failed'"),
    messages: n('SELECT count(*) AS n FROM messages'),
    sessionsByAgent: byAgent
  }
}

/** Records every statement the connection compiles while the callback runs. */
async function preparedDuring(db: SyncDatabase, run: () => unknown): Promise<string[]> {
  const spy = vi.spyOn(db, 'prepare')
  try {
    await run()
    return spy.mock.calls.map(([sql]) => String(sql))
  } finally {
    spy.mockRestore()
  }
}

async function withStore(
  name: string,
  run: (store: SessionSearchStore, db: SyncDatabase) => Promise<void>,
  onError: (error: unknown) => void = () => undefined
): Promise<void> {
  const index = await openSessionSearchIndexFile(name)
  const store = new SessionSearchStore(index.path, onError)
  try {
    // Let the open-time recovery walk finish before measuring.
    await new Promise((resolve) => setTimeout(resolve, 20))
    await run(store, store.connection)
  } finally {
    store.close()
    await index.close()
  }
}

it('matches direct counts after inserts, state changes and deletes', async () => {
  await withStore('ss-counts-exact', async (store, db) => {
    expect(store.stateCounts()).toEqual(direct(db))
    seed(db, 1, 3, 1)
    seed(db, 2, 2, 1, 'codex')
    expect(store.stateCounts()).toEqual(direct(db))
    store.setFileState('2', 'due')
    store.setFileState('3', 'failed', 5)
    expect(store.stateCounts()).toEqual(direct(db))
    db.exec("DELETE FROM sessions WHERE id = 1; DELETE FROM files WHERE path = '1'")
    db.exec('DELETE FROM messages WHERE session_row_id = 1')
    expect(store.stateCounts()).toEqual(direct(db))
    expect(direct(db)).toMatchObject({ due: 1, failed: 1, messages: 2 })
  })
})

it('sees a commit from another connection', async () => {
  await withStore('ss-counts-other-connection', async (store, db) => {
    seed(db, 1, 1, 1)
    expect(store.stateCounts().current).toBe(1)
    const other = new SessionSearchStore(
      String(db.prepare('PRAGMA database_list').get()?.file ?? '')
    )
    try {
      seed(other.connection, 2, 1, 1)
    } finally {
      other.close()
    }
    expect(store.stateCounts()).toEqual(direct(db))
    expect(store.stateCounts().current).toBe(2)
  })
})

it('reuses the counts without querying while nothing was written', async () => {
  await withStore('ss-counts-cached', async (store, db) => {
    seed(db, 1, 4, 1)
    store.stateCounts()
    const sql = await preparedDuring(db, () => {
      for (let i = 0; i < 5; i++) {
        expect(store.stateCounts()).toEqual(direct(db))
      }
    })
    // Only direct() queries count; the store compiled no GROUP BY or count of its own.
    const own = sql.filter((s) => s.includes('GROUP BY') || s.includes('count(*)'))
    expect(own.length).toBe(5 * 5)
  })
})

it('drains nothing on purges that delete nothing', async () => {
  await withStore('ss-drain-idle', async (store, db) => {
    seed(db, 1, 3, 1_000)
    const sql = await preparedDuring(db, async () => {
      for (let i = 0; i < 3; i++) {
        await store.purgeOlderThan(10)
        await store.purgeOlderThan(null)
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(sql.filter((s) => s.includes('FROM messages'))).toEqual([])
    expect(direct(db).messages).toBe(3)
  })
})

it('drains exactly the purged sessions', async () => {
  await withStore('ss-drain-purged', async (store, db) => {
    seed(db, 1, 300, 1)
    seed(db, 2, 2, 1_000)
    await store.purgeOlderThan(10)
    await vi.waitFor(() => expect(direct(db).messages).toBe(2))
    expect(store.stateCounts()).toEqual(direct(db))
  })
})

it('recovers orphans across owner pages in one statement per page', async () => {
  await withStore('ss-drain-recovery', async (_store, db) => {
    db.exec('BEGIN')
    for (let id = 1; id <= 4200; id++) {
      db.prepare("INSERT INTO messages(session_row_id,role) VALUES (?,'user')").run(id)
      if (id % 1000 !== 7 && id !== 4150) {
        db.prepare(
          `INSERT INTO sessions(id,agent,session_id,file_path,title,resume_command)
           VALUES (?,'claude',?,?,'','')`
        ).run(id, String(id), String(id))
      }
    }
    db.exec('COMMIT')
    const sql = await preparedDuring(db, () => drainOrphanedMessages(db, () => false))
    // Two owner pages from one compiled statement; no per-session MIN or parent lookups.
    expect(sql.filter((s) => s.includes('WITH RECURSIVE owners')).length).toBe(1)
    expect(sql.filter((s) => s.includes('SELECT id FROM sessions WHERE id'))).toEqual([])
    expect(Number(db.prepare('SELECT count(*) AS n FROM messages').get()?.n)).toBe(4200 - 6)
    expect(
      db
        .prepare(
          'SELECT count(*) AS n FROM messages WHERE session_row_id NOT IN (SELECT id FROM sessions)'
        )
        .get()?.n
    ).toBe(0)
  })
})

it('never caches counts read inside a transaction that rolls back', async () => {
  await withStore('ss-counts-rollback', async (store, db) => {
    seed(db, 1, 2, 1)
    expect(store.stateCounts()).toEqual(direct(db))
    db.exec('BEGIN')
    seed(db, 2, 3, 1)
    expect(store.stateCounts()).toEqual(direct(db))
    db.exec('ROLLBACK')
    expect(store.stateCounts()).toEqual(direct(db))
    expect(store.stateCounts()).toMatchObject({ current: 1, messages: 2 })
  })
})

it('retries a failed orphan drain on the next sweep', async () => {
  const errors: unknown[] = []
  await withStore(
    'ss-drain-retry',
    async (store, db) => {
      seed(db, 1, 3, 1)
      seed(db, 2, 1, 1_000)
      const exec = db.exec.bind(db)
      let begins = 0
      const spy = vi.spyOn(db, 'exec').mockImplementation((sql: string) => {
        // The purge page is the first write; fail the drain transaction that follows it.
        if (sql === 'BEGIN IMMEDIATE' && ++begins === 2) {
          throw new Error('SQLITE_BUSY')
        }
        return exec(sql)
      })
      try {
        await store.purgeOlderThan(10)
        await vi.waitFor(() => expect(errors.length).toBe(1))
        expect(direct(db).messages).toBe(4)
      } finally {
        spy.mockRestore()
      }
      // A sweep that deletes nothing still drains the session left from the failed attempt.
      await store.purgeOlderThan(10)
      await vi.waitFor(() => expect(direct(db).messages).toBe(1))
    },
    (error) => errors.push(error)
  )
})

it('checks the freelist on every sweep, even with nothing to purge', async () => {
  await withStore('ss-sweep-reclaim', async (store, db) => {
    seed(db, 1, 1, 1_000)
    const spy = vi.spyOn(db, 'pragma')
    try {
      await store.purgeOlderThan(10)
      await vi.waitFor(() =>
        expect(spy.mock.calls.some(([sql]) => String(sql) === 'freelist_count')).toBe(true)
      )
    } finally {
      spy.mockRestore()
    }
  })
})
