import { chmodSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { OgePart } from '../kernel/part'
import { CORE_MIGRATIONS, migrate } from './oge-migrations'
import { OgeTx } from './oge-tx'

/** OGE's own base — the only file it writes. */
export class OgeStore {
  readonly db: DatabaseSync
  private readonly writers = new Map<string, OgeTx>()

  constructor(path: string, parts: readonly OgePart[] = []) {
    this.db = new DatabaseSync(path, { timeout: 5000 })
    if (path !== ':memory:') {
      chmodSync(path, 0o600)
    }
    this.db.exec(
      'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA journal_size_limit = 16777216; PRAGMA temp_store = MEMORY'
    )
    migrate(this.db, 'core', CORE_MIGRATIONS)
    for (const part of parts) {
      migrate(this.db, part.name, part.migrations ?? [])
    }
  }

  as(actor: string): OgeTx {
    let tx = this.writers.get(actor)
    if (!tx) {
      tx = new OgeTx(this.db, actor)
      this.writers.set(actor, tx)
    }
    return tx
  }

  /** All of `write` or none of it. */
  transaction<T>(actor: string, write: (tx: OgeTx) => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = write(this.as(actor))
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      // Why asked: SQLite may have rolled back by itself, and a second one would hide the real error.
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
      throw error
    }
  }

  close(): void {
    this.db.close()
  }
}
