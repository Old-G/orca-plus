// Custom build (hx-work-card, T2 10.12): one card per Lead plan, built in the shade by pulse-works.ts.
// A side table created by PulseCore, like chat_events: no schema version, an older Orca+ simply ignores it.
// gone_at (HX T2f 11.12): set when the plan file was removed, renamed or moved away; the row stays (no
// data is deleted), the read side leaves it out, and a plan that comes back clears it.
const WORKS_TABLE = `
CREATE TABLE IF NOT EXISTS works (
  key TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  plan_path TEXT NOT NULL,
  goal_text TEXT NOT NULL,
  goal_source TEXT NOT NULL CHECK (goal_source IN ('owner', 'lead')),
  state TEXT NOT NULL CHECK (state IN ('going', 'waiting', 'done')),
  state_why TEXT NOT NULL,
  card TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  gone_at INTEGER
);
`

export function ensureWorksTable(db: {
  prepare: (sql: string) => { all: () => Record<string, unknown>[] }
  exec: (sql: string) => unknown
}): void {
  db.exec(WORKS_TABLE)
  // Why: a database made before T2f has the table without gone_at.
  const have = new Set(
    db
      .prepare('PRAGMA table_info(works)')
      .all()
      .map((row) => row.name)
  )
  if (!have.has('gone_at')) {
    db.exec('ALTER TABLE works ADD COLUMN gone_at INTEGER')
  }
}
