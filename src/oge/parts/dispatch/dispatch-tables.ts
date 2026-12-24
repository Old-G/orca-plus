import type { OgeMigration } from '../../kernel/part'

/** A task lives until it is done; an attempt is one chat at it; a letter waits here until its chat has it. */
export const DISPATCH_MIGRATIONS: readonly OgeMigration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE dispatch_task (
  id TEXT PRIMARY KEY, parent TEXT, work_id TEXT, cwd TEXT NOT NULL, brief TEXT NOT NULL, plan_path TEXT,
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'stopped', 'done')), queued_at INTEGER NOT NULL,
  failed_starts INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', fresh INTEGER NOT NULL DEFAULT 0,
  checks_from INTEGER NOT NULL DEFAULT 0,
  step TEXT CHECK (step IN ('plan', 'compact', 'reread')), step_mark TEXT);
CREATE TABLE dispatch_attempt (
  id TEXT PRIMARY KEY, task TEXT NOT NULL, n INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('starting', 'live', 'asleep', 'ended')), window TEXT NOT NULL,
  host_id TEXT, session_id TEXT, status TEXT, start_error TEXT, started_at INTEGER NOT NULL,
  silent_checks INTEGER NOT NULL DEFAULT 0, checked_at INTEGER NOT NULL DEFAULT 0, screen TEXT,
  report TEXT CHECK (report IN ('done', 'failed')), report_text TEXT, UNIQUE (task, n));
CREATE TABLE dispatch_letter (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, task TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'answer', 'step', 'nudge')), body TEXT NOT NULL,
  question TEXT, state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'sending', 'sent')),
  tries INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
CREATE INDEX dispatch_letter_by_task ON dispatch_letter(task, state);
CREATE TABLE dispatch_check (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL UNIQUE, task TEXT NOT NULL, name TEXT NOT NULL,
  green INTEGER NOT NULL, why TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX dispatch_check_by_task ON dispatch_check(task, name);
CREATE TABLE dispatch_question (
  id TEXT PRIMARY KEY, task TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL, closed_at INTEGER);`
  }
]
