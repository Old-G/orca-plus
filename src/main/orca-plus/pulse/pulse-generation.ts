// Custom build (pulse-read-cache): a generation for the tables main reads every minute, so a cached
// read knows when it went stale. Main opens up to four connections on one pulse.db, so a TEMP
// TRIGGER alone sees only this connection's writes; `data_version` moves on every commit by another
// connection or process. Together they cover every writer.
import type Database from '../../sqlite/sync-database'

export const PULSE_CACHED_TABLES = ['inbox', 'journal'] as const
export type PulseCachedTable = (typeof PULSE_CACHED_TABLES)[number]

export type PulseGeneration = (table: PulseCachedTable) => string

/** Installs the triggers on `db` and returns its generation reader; call once per connection. */
export function watchPulseGeneration(db: Database.Database): PulseGeneration {
  const bumps: Record<PulseCachedTable, number> = { inbox: 0, journal: 0 }
  db.function('pulse_generation_bump', (table) => {
    if (table === 'inbox' || table === 'journal') {
      bumps[table] += 1
    }
    return null
  })
  for (const table of PULSE_CACHED_TABLES) {
    for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
      // Why: a rolled-back write still bumps — a spare cache miss, never a stale read.
      db.exec(
        `CREATE TEMP TRIGGER IF NOT EXISTS pulse_generation_${table}_${event.toLowerCase()}
         AFTER ${event} ON main.${table}
         BEGIN SELECT pulse_generation_bump('${table}'); END`
      )
    }
  }
  return (table) => `${Number(db.pragma('main.data_version', { simple: true }))}:${bumps[table]}`
}
