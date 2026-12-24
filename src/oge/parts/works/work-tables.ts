import type { OgeMigration } from '../../kernel/part'

/** What the records say (plan, lead, lock, origin, handover, move, trace) and what follows from it. */
export const WORK_MIGRATIONS: readonly OgeMigration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE works_plan (work_id TEXT PRIMARY KEY, lead TEXT, room TEXT, chats TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE works_lead (
  work_id TEXT, chat TEXT, since INTEGER, until INTEGER, steps INTEGER NOT NULL,
  PRIMARY KEY (work_id, chat)) WITHOUT ROWID;
CREATE INDEX works_lead_by_chat ON works_lead(chat);
CREATE TABLE works_in_plan (chat TEXT, work_id TEXT, PRIMARY KEY (chat, work_id)) WITHOUT ROWID;
CREATE INDEX works_in_plan_by_work ON works_in_plan(work_id);
CREATE TABLE works_lock (
  chat TEXT, work_id TEXT, line TEXT, at INTEGER NOT NULL, PRIMARY KEY (chat, work_id, line)) WITHOUT ROWID;
CREATE TABLE works_origin (
  chat TEXT PRIMARY KEY, continues TEXT, launched_by TEXT, at INTEGER, room TEXT) WITHOUT ROWID;
CREATE INDEX works_origin_continues ON works_origin(continues);
CREATE INDEX works_origin_launched ON works_origin(launched_by);
CREATE TABLE works_handover (
  from_ref TEXT, to_chat TEXT, to_ref TEXT, at INTEGER NOT NULL, PRIMARY KEY (from_ref, to_chat)) WITHOUT ROWID;
CREATE INDEX works_handover_to ON works_handover(to_chat);
CREATE INDEX works_handover_to_ref ON works_handover(to_ref);
CREATE TABLE works_move (chat TEXT, at INTEGER, lead TEXT, PRIMARY KEY (chat, at)) WITHOUT ROWID;
CREATE INDEX works_move_lead ON works_move(lead);
CREATE TABLE works_trace (
  record TEXT, via TEXT, thread TEXT NOT NULL, chat TEXT NOT NULL, at INTEGER NOT NULL, work_id TEXT,
  found_by TEXT, PRIMARY KEY (record, via)) WITHOUT ROWID;
CREATE INDEX works_trace_by_thread ON works_trace(thread, at);
CREATE INDEX works_trace_by_chat ON works_trace(chat);
CREATE TABLE works_placed (record TEXT PRIMARY KEY, found_by TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE works_for (record TEXT PRIMARY KEY, chat TEXT NOT NULL) WITHOUT ROWID;
CREATE INDEX works_for_by_chat ON works_for(chat);
CREATE TABLE works_chat (chat TEXT PRIMARY KEY, work_id TEXT NOT NULL, via TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE works_decision (id TEXT PRIMARY KEY, project TEXT, title TEXT, body TEXT, at INTEGER) WITHOUT ROWID;
CREATE INDEX works_message_by_chat ON message(chat_id);
CREATE INDEX works_wait_by_chat ON wait(chat_id);
CREATE INDEX works_approval_by_chat ON approval(chat_id);`
  },
  {
    version: 2,
    // Why apart from the chat's row: Orca+ rewrites that one, and may show a finished chat as open.
    sql: 'CREATE TABLE works_over (chat TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;'
  },
  {
    version: 3,
    // Whoever linked to it first in a report made it. No text of the report.
    sql: `CREATE TABLE works_mr (
      repo TEXT, mr TEXT, chat TEXT NOT NULL, record TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (mr, repo)) WITHOUT ROWID;`
  }
]
