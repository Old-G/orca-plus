// Custom build (owner-asks, F1 25.12): which answers to his own messages the owner has had in front of him.
// On disk: a restart must neither lose an unread answer nor bring back a read one.
import type { PulseCore } from './pulse-core'

/** Created on every open, no version bump. */
export const OWNER_ASKS_SEEN_TABLE = `
CREATE TABLE IF NOT EXISTS owner_asks_seen (
  session_id TEXT NOT NULL,
  ask_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (session_id, ask_id, outcome)
);
`

// Why a row: messages written before the first look were read, or not, with nobody noting it.
const STARTED = ''
const KEEP_MS = 7 * 24 * 60 * 60_000

export function pulseOwnerAsksSeen(core: () => PulseCore) {
  return {
    /** When the record began; the first call begins it. */
    startedAt: (now: number): number => {
      const { db } = core()
      db.prepare(
        'INSERT OR IGNORE INTO owner_asks_seen (session_id, ask_id, outcome, at) VALUES (?, ?, ?, ?)'
      ).run(STARTED, STARTED, STARTED, now)
      const row = db
        .prepare('SELECT at FROM owner_asks_seen WHERE session_id = ? AND ask_id = ?')
        .get(STARTED, STARTED)
      return Number(row?.at ?? now)
    },
    /** The chats he started himself with a message, as their windows said. */
    openedChats: (since: number): string[] =>
      core()
        .db.prepare(
          "SELECT session_id FROM chat_events WHERE kind = 'opened' AND at >= ? AND json_extract(detail, '$.byOwner') = 1"
        )
        .all(since)
        .map((row) => String(row.session_id)),
    list: (): { sessionId: string; askId: string; outcome: string; at: number }[] =>
      core()
        .db.prepare(
          'SELECT session_id, ask_id, outcome, at FROM owner_asks_seen WHERE session_id <> ?'
        )
        .all(STARTED)
        .map((row) => ({
          sessionId: String(row.session_id),
          askId: String(row.ask_id),
          outcome: String(row.outcome),
          at: Number(row.at)
        })),
    /** The first look stays. */
    note: (
      sessionId: string,
      asks: readonly { askId: string; outcome: string }[],
      at: number
    ): void => {
      const { db } = core()
      const add = db.prepare(
        'INSERT OR IGNORE INTO owner_asks_seen (session_id, ask_id, outcome, at) VALUES (?, ?, ?, ?)'
      )
      for (const { askId, outcome } of asks) {
        add.run(sessionId, askId, outcome, at)
      }
      db.prepare('DELETE FROM owner_asks_seen WHERE session_id <> ? AND at < ?').run(
        STARTED,
        at - KEEP_MS
      )
    }
  }
}
