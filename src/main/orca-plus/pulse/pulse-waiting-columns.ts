// Custom build (pulse-next, C1): columns added to `waitings` outside the versioned steps.
import type Database from '../../sqlite/sync-database'

/** `next_action`: what to do once the answer comes (`pulse wait add --next`).
 *  Why outside STEPS: an added column needs no version bump, so the build before this one still opens
 *  the file (a newer user_version is refused); it reads rows with SELECT * and ignores the column. */
export function ensureWaitingNextColumn(db: Database.Database): void {
  const have = new Set(
    db
      .prepare('PRAGMA table_info(waitings)')
      .all()
      .map((row) => (row as { name?: unknown }).name)
  )
  if (!have.has('next_action')) {
    db.exec('ALTER TABLE waitings ADD COLUMN next_action TEXT')
  }
  if (!have.has('sent_ts')) {
    db.exec('ALTER TABLE waitings ADD COLUMN sent_ts TEXT')
  }
  if (!have.has('implicit_source')) {
    db.exec('ALTER TABLE waitings ADD COLUMN implicit_source INTEGER')
  }
  // Custom build (pulse-wake, C2): `pulse wait add --wake` — the person's answer brings the chat back.
  if (!have.has('wake')) {
    db.exec('ALTER TABLE waitings ADD COLUMN wake INTEGER')
  }
  // Router v3 T2b: 1 when the answer was marked handled without reaching a chat (Skip, a thanks).
  if (!have.has('reply_skipped')) {
    db.exec('ALTER TABLE waitings ADD COLUMN reply_skipped INTEGER')
  }
  // Codex 04.12: the chat the owner sent the answer to, when not the asker's line.
  if (!have.has('reply_delivered_to')) {
    db.exec('ALTER TABLE waitings ADD COLUMN reply_delivered_to TEXT')
  }
  // Owner 09.12: every Slack message of an answer made of several, comma-separated; null for one.
  if (!have.has('reply_parts')) {
    db.exec('ALTER TABLE waitings ADD COLUMN reply_parts TEXT')
  }
  // Codex 16.12: every message the waiting's earlier answers took, comma-separated; a newer answer
  // replaces reply_ts and reply_parts, and the claim on the older one must outlive a restart.
  if (!have.has('reply_claims')) {
    db.exec('ALTER TABLE waitings ADD COLUMN reply_claims TEXT')
  }
  // Custom build (clickup-waiting-queue, T5 16.12): an answer that came while the waiting's answer was
  // still unread, as JSON; it becomes the answer once that one is handled. Null for none.
  if (!have.has('reply_next')) {
    db.exec('ALTER TABLE waitings ADD COLUMN reply_next TEXT')
  }
}
