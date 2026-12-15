// Custom build (pulse-read-cache): a generation for the tables main reads every minute, so a cached
// read knows when it went stale. Main opens up to four connections on one pulse.db, so a TEMP
// TRIGGER alone sees only this connection's writes; `data_version` moves on every commit by another
// connection or process. Together they cover every writer.
import type Database from '../../sqlite/sync-database'

export const PULSE_CACHED_TABLES = ['inbox', 'journal'] as const
export type PulseCachedTable = (typeof PULSE_CACHED_TABLES)[number]

/** `kinds`: the generation of reads that touch only rows of these kinds (inbox only). It holds through
 *  writes to other kinds of this connection, so a poller of a quiet kind keeps its cached rows while
 *  `agent-finished` cards come and go. A commit by another connection moves every kind (data_version). */
const MAX_KINDS = 256

export type PulseGeneration = (table: PulseCachedTable, kinds?: readonly string[]) => string

/** Installs the triggers on `db` and returns its generation reader; call once per connection. */
export function watchPulseGeneration(db: Database.Database): PulseGeneration {
  const bumps: Record<PulseCachedTable, number> = { inbox: 0, journal: 0 }
  const inboxKinds = new Map<string, number>()
  // Why: bounded — a flood of distinct kinds clears the map and moves `epoch`, which every key holds.
  let epoch = 0
  db.function('pulse_generation_bump', (table, kind) => {
    if (table === 'inbox' || table === 'journal') {
      bumps[table] += 1
    }
    if (table === 'inbox' && typeof kind === 'string') {
      if (inboxKinds.size >= MAX_KINDS && !inboxKinds.has(kind)) {
        inboxKinds.clear()
        epoch += 1
      }
      inboxKinds.set(kind, (inboxKinds.get(kind) ?? 0) + 1)
    }
    return null
  })
  for (const table of PULSE_CACHED_TABLES) {
    for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
      // Why: an inbox row names its kind; an UPDATE may move a row from one kind to another, so both
      // count. Both calls also bump the table's own counter — spare misses, never stale reads.
      const call = (kind: string) =>
        table === 'inbox'
          ? `pulse_generation_bump('inbox', ${kind})`
          : `pulse_generation_bump('${table}', NULL)`
      const body =
        event === 'INSERT'
          ? call('NEW.kind')
          : event === 'DELETE'
            ? call('OLD.kind')
            : `${call('OLD.kind')}, ${call('NEW.kind')}`
      // Why: a rolled-back write still bumps — a spare cache miss, never a stale read.
      db.exec(
        `CREATE TEMP TRIGGER IF NOT EXISTS pulse_generation_${table}_${event.toLowerCase()}
         AFTER ${event} ON main.${table}
         BEGIN SELECT ${body}; END`
      )
    }
  }
  return (table, kinds) => {
    const version = Number(db.pragma('main.data_version', { simple: true }))
    if (table === 'inbox' && kinds !== undefined) {
      return `${version}:${epoch}:${[...kinds]
        .sort()
        .map((kind) => inboxKinds.get(kind) ?? 0)
        .join('.')}`
    }
    return `${version}:${bumps[table]}`
  }
}
