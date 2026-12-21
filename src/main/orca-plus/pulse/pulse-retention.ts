// Custom build (T10 pulse-retention): pulse.db keeps 30 days. Older events, settled bell cards and
// settled journal rows go in small steps; open cards, open waitings, pending drafts and open journal
// rows are never touched, nor the newest «already handled» marker a source still checks against.
import { rmSync } from 'node:fs'
import type { PulseCore } from './pulse-core'

export const PULSE_KEEP_MS = 30 * 86_400_000
const STEP_ROWS = 2000

const RUNS_TABLE = `CREATE TABLE IF NOT EXISTS pulse_prune_runs (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, cut INTEGER NOT NULL, events INTEGER NOT NULL, inbox INTEGER NOT NULL,
  journal INTEGER NOT NULL, backup TEXT, vacuumed_at INTEGER)`

// Why the newest per kind+entity for drafts/conversations: those events are state (owner post, ledger
// draft, open loops, «looked up to»), read as «the latest one».
const STEPS = [
  {
    table: 'events',
    key: 'seq',
    gone: `at < ? AND (
      (entity = 'inbox' AND entity_id NOT IN (SELECT id FROM inbox WHERE done_at IS NULL))
      OR (entity = 'journal' AND entity_id NOT IN (SELECT id FROM journal WHERE status = 'open'))
      OR (entity = 'waiting' AND entity_id NOT IN (SELECT id FROM waitings WHERE status = 'open'))
      OR entity IN ('decision', 'person')
      OR (entity IN ('draft', 'conversation')
        AND entity_id NOT IN (SELECT id FROM drafts WHERE status = 'pending')
        AND EXISTS (SELECT 1 FROM events n WHERE n.kind = events.kind
          AND n.entity_id = events.entity_id AND n.seq > events.seq)))`
  },
  {
    // Why keep the newest handled card per key: alreadyHandled() stops a source re-raising it.
    table: 'inbox',
    key: 'rowid',
    gone: `done_at IS NOT NULL AND done_at < ? AND (done_action = 'gone' OR dedupe_key IS NULL
      OR EXISTS (SELECT 1 FROM inbox n WHERE n.dedupe_key = inbox.dedupe_key AND n.done_at IS NOT NULL
        AND (n.done_action IS NULL OR n.done_action != 'gone')
        AND (n.created_at > inbox.created_at OR (n.created_at = inbox.created_at AND n.id > inbox.id))))`
  },
  // Why keep session.*: handoff rows are a chat's lineage, read with no time window.
  {
    table: 'journal',
    key: 'rowid',
    gone: `status != 'open' AND at < ? AND kind NOT LIKE 'session.%'`
  }
] as const

export type PulsePruneResult = { events: number; inbox: number; journal: number; first: boolean }

export function pulseRetention(core: () => PulseCore) {
  let made: unknown = null
  // Why once per connection: exec drops the statement cache.
  const runs = () => {
    const db = core().db
    if (made !== db) {
      db.exec(RUNS_TABLE)
      made = db
    }
    return db
  }
  return {
    /** Deletes rows older than 30 days, STEP_ROWS keys per transaction with `pause` between steps.
     *  The first run backs the file up first; a failed backup deletes nothing. */
    async prune(opts: {
      now: number
      backupPath: () => string
      pause: () => Promise<void>
    }): Promise<PulsePruneResult> {
      const cut = opts.now - PULSE_KEEP_MS
      const first = !runs().prepare('SELECT 1 FROM pulse_prune_runs LIMIT 1').get()
      const backup = first ? opts.backupPath() : null
      if (backup) {
        try {
          await core().db.backup(backup)
        } catch (error) {
          rmSync(backup, { force: true })
          throw error
        }
      }
      const gone = { events: 0, inbox: 0, journal: 0 }
      for (const step of STEPS) {
        const window = core().db.prepare(
          `SELECT MAX(k) AS hi FROM (SELECT ${step.key} AS k FROM ${step.table}
            WHERE ${step.key} > ? ORDER BY ${step.key} LIMIT ${STEP_ROWS})`
        )
        const drop = core().db.prepare(
          `DELETE FROM ${step.table} WHERE ${step.key} > ? AND ${step.key} <= ? AND ${step.gone}`
        )
        let lo = 0
        for (;;) {
          const hi = window.get(lo)?.hi
          if (typeof hi !== 'number') {
            break
          }
          gone[step.table] += core().transaction(() => Number(drop.run(lo, hi, cut).changes))
          lo = hi
          await opts.pause()
        }
      }
      runs()
        .prepare(
          'INSERT INTO pulse_prune_runs (at, cut, events, inbox, journal, backup) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(opts.now, cut, gone.events, gone.inbox, gone.journal, backup)
      return { ...gone, first }
    },
    /** True once the first prune ran and its VACUUM is still owed. */
    vacuumOwed: (): boolean =>
      Boolean(
        runs()
          .prepare(
            'SELECT 1 FROM pulse_prune_runs WHERE id = (SELECT MIN(id) FROM pulse_prune_runs) AND vacuumed_at IS NULL'
          )
          .get()
      ),
    /** Shrinks the file after the first prune; blocks this connection, so callers pick an idle moment. */
    vacuum(now: number): void {
      core().db.exec('VACUUM')
      core().db.pragma('wal_checkpoint(TRUNCATE)')
      runs()
        .prepare(
          'UPDATE pulse_prune_runs SET vacuumed_at = ? WHERE id = (SELECT MIN(id) FROM pulse_prune_runs)'
        )
        .run(now)
    }
  }
}
