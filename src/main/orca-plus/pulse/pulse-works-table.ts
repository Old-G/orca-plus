// Custom build (hx-work-card, T2 10.12): one card per Lead plan, built in the shade by pulse-works.ts.
// A side table created by PulseCore, like chat_events: no schema version, an older Orca+ simply ignores it.
export const WORKS_TABLE = `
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
  updated_at INTEGER NOT NULL
);
`
