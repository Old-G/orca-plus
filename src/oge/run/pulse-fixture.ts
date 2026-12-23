import { DatabaseSync } from 'node:sqlite'

/** The columns OGE reads from Orca+'s base, with one chat, one person and `messages` thread lines. */
export function createPulseFixture(path: string, messages: number): DatabaseSync {
  const db = new DatabaseSync(path)
  db.exec(`
CREATE TABLE people (id TEXT PRIMARY KEY, name TEXT, slack_user_id TEXT, clickup_user_id TEXT, role TEXT, notes TEXT);
CREATE TABLE works (key TEXT PRIMARY KEY, title TEXT, plan_path TEXT, goal_text TEXT, goal_source TEXT, state TEXT,
  state_why TEXT, created_at INTEGER, updated_at INTEGER, gone_at INTEGER);
CREATE TABLE hq_work (work_id TEXT PRIMARY KEY, plan_key TEXT UNIQUE);
CREATE TABLE sessions (session_id TEXT PRIMARY KEY, address TEXT, agent TEXT, worktree_id TEXT, project TEXT, state TEXT,
  opened_at INTEGER, last_activity_at INTEGER, closed_at INTEGER, parent_session_id TEXT);
CREATE TABLE chat_roles (session_id TEXT PRIMARY KEY, role TEXT, at INTEGER);
CREATE TABLE chat_links (session_id TEXT PRIMARY KEY, parent_session_id TEXT, via TEXT, at INTEGER);
CREATE TABLE waitings (id TEXT PRIMARY KEY, direction TEXT, person_id TEXT, agent_session_id TEXT, title TEXT,
  detail TEXT, expects TEXT, source TEXT, source_ref TEXT, status TEXT, due_at INTEGER, next_action TEXT,
  resolution TEXT, created_at INTEGER, resolved_at INTEGER, conversation_id TEXT);
CREATE TABLE conversations (id TEXT PRIMARY KEY, key TEXT, title TEXT, last_at INTEGER);
CREATE TABLE conversation_messages (conversation_id TEXT, ts TEXT, direction TEXT, author_id TEXT, text TEXT,
  link TEXT, at INTEGER, session_id TEXT, reader TEXT, PRIMARY KEY (conversation_id, ts));
CREATE TABLE drafts (id TEXT PRIMARY KEY, kind TEXT, target TEXT, body TEXT, person_id TEXT, source_ref TEXT,
  status TEXT, created_at INTEGER, updated_at INTEGER, payload TEXT);
CREATE TABLE decisions (id TEXT PRIMARY KEY, kind TEXT, draft_id TEXT, title TEXT, body TEXT, outcome TEXT,
  person_id TEXT, source TEXT, decided_at INTEGER);
INSERT INTO people VALUES ('p1', 'Ann', 'U1', NULL, NULL, NULL);
INSERT INTO sessions VALUES ('s1', 'acme/ann', 'claude', NULL, 'acme', 'working', 1, 1, NULL, NULL);
INSERT INTO conversations VALUES ('c1', 'slack:C1:1.1', 'Acme', 1);
BEGIN`)
  const add = db.prepare(
    "INSERT INTO conversation_messages VALUES ('c1', ?, 'in', 'U1', 'hello', NULL, 1, NULL, 'slack-api')"
  )
  for (let n = 0; n < messages; n++) {
    add.run(`1.${n}`)
  }
  db.exec('COMMIT')
  return db
}
