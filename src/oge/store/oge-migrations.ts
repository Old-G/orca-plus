import type { DatabaseSync } from 'node:sqlite'
import { OGE_LINK_ENDS, OGE_RELATIONS } from '../kernel/contract'
import type { OgeMigration } from '../kernel/part'

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ')

export const CORE_MIGRATIONS: readonly OgeMigration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE work (
  id TEXT PRIMARY KEY, key TEXT UNIQUE, title TEXT, goal TEXT, goal_source TEXT, project TEXT, state TEXT,
  state_why TEXT, plan_path TEXT, rev INTEGER NOT NULL DEFAULT 1, created_at INTEGER, updated_at INTEGER,
  closed_at INTEGER);
CREATE TABLE chat (
  id TEXT PRIMARY KEY, address TEXT, agent TEXT, role TEXT, parent_id TEXT, work_id TEXT, project TEXT,
  cwd TEXT, host TEXT, host_ref TEXT, profile TEXT, model TEXT, effort TEXT, permission_mode TEXT, state TEXT,
  opened_at INTEGER, last_activity_at INTEGER, closed_at INTEGER);
CREATE INDEX chat_by_address ON chat(address);
CREATE INDEX chat_by_work ON chat(work_id);
CREATE TABLE message (
  id TEXT PRIMARY KEY, direction TEXT, channel TEXT, conversation_key TEXT, thread_ref TEXT, author_ref TEXT,
  person_id TEXT, chat_id TEXT, work_id TEXT, body TEXT, url TEXT, external_id TEXT, idempotency_key TEXT UNIQUE,
  status TEXT CHECK (status IN ('received', 'queued', 'sending', 'sent', 'unknown', 'failed')), at INTEGER);
CREATE INDEX message_by_conversation ON message(conversation_key, at);
CREATE TABLE person (
  id TEXT PRIMARY KEY, name TEXT, slack_user_id TEXT, clickup_user_id TEXT, gitlab_user TEXT, email TEXT,
  role TEXT, notes TEXT);
CREATE TABLE wait (
  id TEXT PRIMARY KEY, direction TEXT, person_id TEXT, work_id TEXT, chat_id TEXT, title TEXT, detail TEXT,
  expects TEXT, source_url TEXT, status TEXT, due_at INTEGER, wake_chat_id TEXT, sent_message_id TEXT,
  reply_message_id TEXT, next_action TEXT, resolution TEXT, revision INTEGER, created_at INTEGER,
  resolved_at INTEGER);
CREATE INDEX wait_by_status ON wait(status);
CREATE TABLE approval (
  id TEXT PRIMARY KEY, kind TEXT CHECK (kind IN ('send', 'choice', 'decision')), chat_id TEXT, work_id TEXT,
  person_id TEXT, channel TEXT, operation TEXT, target TEXT, tool_name TEXT, tool_input TEXT, body TEXT,
  content_hash TEXT, edited_body TEXT, status TEXT, decided_by TEXT, decided_via TEXT, decided_at INTEGER,
  released_at INTEGER, sent_message_id TEXT, created_at INTEGER);
CREATE TABLE evidence (
  id TEXT PRIMARY KEY, work_id TEXT, chat_id TEXT,
  kind TEXT CHECK (kind IN ('reported', 'verified', 'failed')), claim TEXT, check_cmd TEXT, outcome TEXT,
  url TEXT, verified_by TEXT, at INTEGER);
CREATE TABLE link (
  from_type TEXT NOT NULL CHECK (from_type IN (${list(OGE_LINK_ENDS)})), from_id TEXT NOT NULL,
  rel TEXT NOT NULL CHECK (rel IN (${list(OGE_RELATIONS)})),
  to_type TEXT NOT NULL CHECK (to_type IN (${list(OGE_LINK_ENDS)})), to_id TEXT NOT NULL,
  source TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (from_type, from_id, rel, to_type, to_id)) WITHOUT ROWID;
CREATE INDEX link_to ON link(to_type, to_id, rel);
CREATE INDEX link_by_source ON link(source);
CREATE TABLE event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL,
  entity TEXT NOT NULL, entity_id TEXT NOT NULL, payload TEXT NOT NULL, dedupe_key TEXT UNIQUE);
CREATE TABLE oge_state (name TEXT PRIMARY KEY, value TEXT NOT NULL);`
  },
  {
    // A work's id is always Orca+'s own; the made-up `plan:<key>` ones go, and the plans are read again.
    version: 2,
    sql: `
DELETE FROM link WHERE (from_type = 'work' AND from_id LIKE 'plan:%') OR (to_type = 'work' AND to_id LIKE 'plan:%');
DELETE FROM event WHERE entity = 'work' AND entity_id LIKE 'plan:%';
DELETE FROM work WHERE id LIKE 'plan:%';
DELETE FROM oge_state WHERE name = 'plans';`
  }
]

/** Each owner (the core, a part) climbs its own ladder, so two rows never fight over a version number. */
export function migrate(
  db: DatabaseSync,
  owner: string,
  migrations: readonly OgeMigration[]
): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS oge_migration (owner TEXT, version INTEGER, PRIMARY KEY (owner, version))'
  )
  const done = db.prepare('SELECT 1 FROM oge_migration WHERE owner = ? AND version = ?')
  for (const migration of migrations) {
    db.exec('BEGIN IMMEDIATE')
    try {
      if (!done.get(owner, migration.version)) {
        db.exec(migration.sql)
        db.prepare('INSERT INTO oge_migration VALUES (?, ?)').run(owner, migration.version)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}
