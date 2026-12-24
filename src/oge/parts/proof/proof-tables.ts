import type { OgeMigration } from '../../kernel/part'

export const PROOF_MIGRATIONS: readonly OgeMigration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE proof_plan (work_id TEXT PRIMARY KEY, path TEXT NOT NULL, seen TEXT, brief TEXT) WITHOUT ROWID;
CREATE INDEX proof_evidence_by_work ON evidence(work_id);
CREATE TABLE proof_question (
  id TEXT PRIMARY KEY, title TEXT, chat TEXT, at INTEGER, status TEXT) WITHOUT ROWID;
CREATE TABLE proof_lesson (
  text TEXT, work_id TEXT, source TEXT NOT NULL, at INTEGER, PRIMARY KEY (work_id, text)) WITHOUT ROWID;
CREATE INDEX proof_lesson_by_day ON proof_lesson(at);
CREATE TABLE proof_review (
  id TEXT PRIMARY KEY, work_id TEXT NOT NULL, diff TEXT NOT NULL, lines INTEGER NOT NULL, fix TEXT,
  state TEXT NOT NULL CHECK (state IN ('reviewing', 'fixing', 'rechecking', 'clean', 'unsettled')),
  at INTEGER NOT NULL);
CREATE TABLE proof_finding (
  review TEXT NOT NULL, id TEXT NOT NULL, severity TEXT NOT NULL CHECK (severity IN ('P0', 'P1')),
  title TEXT NOT NULL, place TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'fixed', 'left')), PRIMARY KEY (review, id));`
  },
  // When each result was first seen where it stands now, to tell the later of two that disagree.
  { version: 2, sql: 'ALTER TABLE proof_plan ADD COLUMN results TEXT' }
]
