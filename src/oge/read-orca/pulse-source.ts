import { DatabaseSync } from 'node:sqlite'
import type { OgeRow, OgeTx } from '../store/oge-tx'
import type { OgeStore } from '../store/oge-store'

/** One read of the live base. `apply` must give the same result however often it sees a row. */
export type PulseSource = {
  name: string
  /** The FROM clause; the first table is aliased `t` and pages by its rowid. */
  from: string
  columns: string
  where?: string
  /** True for rows that may have changed since `:since`; without it every pass reads the whole table. */
  changedSince?: string
  apply: (row: OgeRow, tx: OgeTx) => void
}

type SourceCursor = {
  /** Rows changed before this moment are already in. */
  since: number
  fullAt: number
  /** An unfinished pass, picked up where it stopped. */
  pass: { full: boolean; since: number; startedAt: number; rowid: number } | null
}

// Why: a row may be stamped a little before it is committed.
const OVERLAP_MS = 2 * 60 * 1000
const FULL_EVERY_MS = 10 * 60 * 1000
export const PULSE_PAGE_ROWS = 500

/** Opens the live base read only, for one short pass. Never through PulseCore: it migrates on open. */
export function openPulse(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: true, timeout: 2000 })
  // Why in memory: the sandbox gives SQLite no folder for temp files, and a big sort needs one.
  db.exec('PRAGMA query_only = ON; PRAGMA cache_size = -4096; PRAGMA temp_store = MEMORY')
  return db
}

/** Reads what is new page by page; each page and its cursor land in one transaction. Returns the rows read. */
export async function readSource(
  pulse: DatabaseSync,
  store: OgeStore,
  source: PulseSource,
  options: { now?: () => number; pageRows?: number } = {}
): Promise<number> {
  const now = options.now ?? Date.now
  const pageRows = options.pageRows ?? PULSE_PAGE_ROWS
  const name = `pulse:${source.name}`
  let cursor: SourceCursor = store.as('reader').state<SourceCursor>(name) ?? {
    since: 0,
    fullAt: 0,
    pass: null
  }
  const startedAt = now()
  const pass = cursor.pass ?? {
    full: !source.changedSince || startedAt - cursor.fullAt >= FULL_EVERY_MS,
    since: Math.max(0, cursor.since - OVERLAP_MS),
    startedAt,
    rowid: 0
  }
  const conditions = ['t.rowid > :rowid', source.where, pass.full ? null : source.changedSince]
  const page = pulse.prepare(
    `SELECT t.rowid AS _rowid, ${source.columns} FROM ${source.from}
     WHERE ${conditions
       .filter(Boolean)
       .map((part) => `(${part})`)
       .join(' AND ')}
     ORDER BY t.rowid LIMIT ${pageRows}`
  )
  let read = 0
  for (;;) {
    const rows = page.all(
      pass.full ? { rowid: pass.rowid } : { rowid: pass.rowid, since: pass.since }
    )
    const last = rows.length < pageRows
    pass.rowid = Number(rows.at(-1)?._rowid ?? pass.rowid)
    cursor = last
      ? { since: pass.startedAt, fullAt: pass.full ? pass.startedAt : cursor.fullAt, pass: null }
      : { ...cursor, pass }
    store.transaction('reader', (tx) => {
      for (const row of rows) {
        source.apply(row, tx)
      }
      tx.setState(name, cursor)
    })
    read += rows.length
    if (last) {
      return read
    }
    await new Promise((resolve) => setImmediate(resolve))
  }
}
