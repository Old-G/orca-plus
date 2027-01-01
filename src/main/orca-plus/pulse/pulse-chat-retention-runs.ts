// Custom build (chat-retention): what each run of the 14-day chat deletion did.
import type { ChatRetentionRun } from '../chat-retention/chat-retention-run'
import type { PulseCore } from './pulse-core'

const RUNS_TABLE = `CREATE TABLE IF NOT EXISTS chat_retention_runs (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, deleted INTEGER NOT NULL, refused TEXT NOT NULL,
  kept TEXT NOT NULL, stopped TEXT)`

export function pulseChatRetentionRuns(core: () => PulseCore) {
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
    hasDeleted: (): boolean =>
      Boolean(runs().prepare('SELECT 1 FROM chat_retention_runs WHERE deleted > 0 LIMIT 1').get()),
    record(run: ChatRetentionRun): void {
      runs()
        .prepare(
          'INSERT INTO chat_retention_runs (at, deleted, refused, kept, stopped) VALUES (?, ?, ?, ?, ?)'
        )
        .run(
          run.at,
          run.deleted,
          JSON.stringify(run.refused),
          JSON.stringify(run.kept),
          run.stopped
        )
    }
  }
}
