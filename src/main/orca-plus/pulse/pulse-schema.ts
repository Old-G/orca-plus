// Custom build (pulse): schema of orca-plus-pulse.db. A new version appends one step to STEPS;
// a step never edits an earlier one, so every database climbs the same ladder.
import type Database from '../../sqlite/sync-database'
import { CHAT_LEAD_MOVES_TABLE } from './pulse-chat-lead-moves'
import { ROUTER_TABLES, ensureRouterLogColumns } from './pulse-router-graph'
import { OWNER_ASKS_SEEN_TABLE } from './pulse-owner-asks-seen'
import { PULSE_HOT_INDEXES } from './pulse-hot-indexes'
import { TASK_LOCKS_TABLE } from './pulse-task-locks'
import { ensureWaitingNextColumn } from './pulse-waiting-columns'
import { ensureOutgoingRuleScopeColumn } from './pulse-outgoing-rules'

const V1 = `
CREATE TABLE people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slack_user_id TEXT,
  clickup_user_id TEXT,
  role TEXT,
  notes TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX people_slack ON people(slack_user_id) WHERE slack_user_id IS NOT NULL;
CREATE UNIQUE INDEX people_clickup ON people(clickup_user_id) WHERE clickup_user_id IS NOT NULL;

CREATE TABLE waitings (
  id TEXT PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('on-me', 'on-them')),
  person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  project TEXT,
  title TEXT NOT NULL,
  detail TEXT,
  source TEXT NOT NULL,
  source_ref TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'cancelled')),
  due_at INTEGER,
  resolution TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX waitings_by_status ON waitings(status, direction, created_at);

CREATE TABLE drafts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('message', 'clickup-task', 'clickup-comment', 'other')),
  target TEXT,
  title TEXT,
  body TEXT NOT NULL,
  project TEXT,
  person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  source_ref TEXT,
  fingerprint TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'sent', 'failed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX drafts_fingerprint ON drafts(kind, fingerprint) WHERE fingerprint IS NOT NULL;
CREATE INDEX drafts_by_status ON drafts(status, created_at);

CREATE TABLE decisions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('decision', 'approval')),
  title TEXT NOT NULL,
  body TEXT,
  outcome TEXT CHECK (outcome IN ('approved', 'edited', 'rejected')),
  project TEXT,
  person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  draft_id TEXT REFERENCES drafts(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  decided_at INTEGER NOT NULL,
  mirrored_path TEXT,
  CHECK ((kind = 'approval') = (outcome IS NOT NULL))
);
CREATE INDEX decisions_by_time ON decisions(decided_at);

CREATE TABLE inbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  urgency TEXT NOT NULL DEFAULT 'normal' CHECK (urgency IN ('normal', 'urgent')),
  ref_kind TEXT,
  ref_id TEXT,
  actions TEXT NOT NULL DEFAULT '[]',
  dedupe_key TEXT,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  done_at INTEGER,
  done_action TEXT
);
CREATE UNIQUE INDEX inbox_open_dedupe ON inbox(dedupe_key)
  WHERE dedupe_key IS NOT NULL AND done_at IS NULL;
CREATE INDEX inbox_open ON inbox(done_at, created_at);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  payload TEXT NOT NULL
);
`

// Custom build (outgoing-approval): the held agent tool call behind a gate draft, as JSON.
const V2 = `ALTER TABLE drafts ADD COLUMN payload TEXT;`

// Custom build (hq-waiting-replies): the chat that waits, and the latest answer from the person.
const V3 = `
ALTER TABLE waitings ADD COLUMN agent_session_id TEXT;
ALTER TABLE waitings ADD COLUMN pane_key TEXT;
ALTER TABLE waitings ADD COLUMN worktree_id TEXT;
ALTER TABLE waitings ADD COLUMN reply TEXT;
ALTER TABLE waitings ADD COLUMN reply_author TEXT;
ALTER TABLE waitings ADD COLUMN reply_ts TEXT;
ALTER TABLE waitings ADD COLUMN replied_at INTEGER;
ALTER TABLE waitings ADD COLUMN reply_delivered_at INTEGER;
`

// Custom build (hq-sent-history): where an approved call went and who sent it, as JSON.
const V4 = `ALTER TABLE decisions ADD COLUMN context TEXT;`

// Custom build (hq-feed): HQ's feed of outside events, one row per thing, updated in place.
const V5 = `
CREATE TABLE IF NOT EXISTS feed (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  url TEXT,
  project TEXT,
  person TEXT,
  seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feed_at ON feed(at);
`

// Custom build (hq-feed-posts): the readable post a model wrote for a feed row; null until written.
// Why the DELETE: the first feed kept approved commands as «sent»; the collector re-adds real messages.
const V6 = `ALTER TABLE feed ADD COLUMN post TEXT;
DELETE FROM feed WHERE kind = 'sent';`

// Custom build (hq-reply-source-link): where the answer was said (Slack permalink, ClickUp comment).
const V7 = `ALTER TABLE waitings ADD COLUMN reply_link TEXT;`

// Custom build (hq-plus-journal): HQ+'s event journal, one row per thing that happened, its room
// first; and the agent sessions working on its threads. IF NOT EXISTS: older-version tests re-run it.
const V8 = `
CREATE TABLE IF NOT EXISTS journal (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  workspace TEXT NOT NULL,
  kind TEXT NOT NULL,
  project TEXT,
  address TEXT,
  session_id TEXT,
  person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  body TEXT,
  needs TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
  reply_to TEXT,
  ref_kind TEXT,
  ref_id TEXT,
  links TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL,
  dedupe_key TEXT
);
CREATE INDEX IF NOT EXISTS journal_by_workspace ON journal(workspace, at);
CREATE INDEX IF NOT EXISTS journal_by_address ON journal(address, at);
CREATE INDEX IF NOT EXISTS journal_by_needs ON journal(needs, status);
CREATE INDEX IF NOT EXISTS journal_by_project ON journal(project, at);
CREATE UNIQUE INDEX IF NOT EXISTS journal_dedupe ON journal(dedupe_key);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  address TEXT,
  agent TEXT,
  worktree_id TEXT,
  workspace TEXT NOT NULL,
  project TEXT,
  state TEXT NOT NULL CHECK (state IN ('queued', 'working', 'waiting', 'done', 'closed')),
  context_pct INTEGER,
  opened_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  closed_at INTEGER,
  parent_session_id TEXT,
  task_ref TEXT
);
CREATE INDEX IF NOT EXISTS sessions_by_address ON sessions(address, opened_at);
CREATE INDEX IF NOT EXISTS sessions_by_workspace ON sessions(workspace, last_activity_at);
`

// Custom build (hq-plus-person-replies): who said the answer, by Slack / ClickUp user id — an answer
// passes to the asking chat by itself only from the person it was asked of.
const V9 = `ALTER TABLE waitings ADD COLUMN reply_author_id TEXT;`

// Custom build (hq-request-ledger): one conversation (a Slack thread, a ClickUp task, an MR, a mail
// thread) is one card; every reader appends its messages here, and a waiting knows what was sent,
// where, and what it waits for.
const V10 = `
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  project TEXT,
  project_how TEXT,
  title TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'fyi' CHECK (state IN ('you', 'wait', 'fyi', 'done')),
  state_why TEXT,
  session_id TEXT,
  created_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);
CREATE INDEX conversations_by_last ON conversations(last_at);
CREATE INDEX conversations_by_project ON conversations(project, last_at);

CREATE TABLE conversation_messages (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  ts TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  author TEXT,
  author_id TEXT,
  text TEXT NOT NULL,
  link TEXT,
  reader TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, ts)
);

ALTER TABLE waitings ADD COLUMN conversation_id TEXT;
ALTER TABLE waitings ADD COLUMN draft_id TEXT;
ALTER TABLE waitings ADD COLUMN decision_id TEXT;
ALTER TABLE waitings ADD COLUMN sent_text TEXT;
ALTER TABLE waitings ADD COLUMN sent_at INTEGER;
ALTER TABLE waitings ADD COLUMN expects TEXT;
CREATE INDEX waitings_by_conversation ON waitings(conversation_id);
`

// Custom build (hq-ledger-feed): the owner's project for a channel, picked on one of its threads in
// HQ+; the channel's new threads take it.
const V11 = `
CREATE TABLE ledger_rules (
  place TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  at INTEGER NOT NULL
);
`

// Custom build (hq-request-ledger): which chat sent an outgoing message, and the approval it went out
// under — so the chat's next waiting finds its own send, and one message is recorded once.
const V12 = `
ALTER TABLE conversation_messages ADD COLUMN session_id TEXT;
ALTER TABLE conversation_messages ADD COLUMN decision_id TEXT;
CREATE INDEX conversation_messages_by_session ON conversation_messages(session_id, at);
`

// Custom build (hq-attribution-log, owner 03.11): each guess about a conversation's project, chat or
// card kind beside the owner's choice, so how often a guess is right can be counted per source and field.
const V13 = `
CREATE TABLE attribution_log (
  id TEXT PRIMARY KEY,
  conversation_key TEXT NOT NULL,
  source TEXT NOT NULL,
  field TEXT NOT NULL CHECK (field IN ('project', 'chat', 'kind', 'state')),
  guess TEXT,
  guess_how TEXT NOT NULL,
  confidence REAL,
  why TEXT,
  guessed_at INTEGER NOT NULL,
  final TEXT,
  final_how TEXT CHECK (final_how IN ('confirm', 'edit', 'skip')),
  final_at INTEGER
);
CREATE INDEX attribution_open ON attribution_log(conversation_key, field, final_at);
CREATE INDEX attribution_by_final ON attribution_log(final_at);
`

// Custom build (hq-attribution-log, owner 03.11): his own words on why a guess was wrong.
const V14 = `ALTER TABLE attribution_log ADD COLUMN owner_why TEXT;`

// Custom build (hq-plus-chat-tree, owner 04.11): which chat started a chat or handed it work — `orca agent
// launch` or `orca chat send` from a chat. One parent per chat, the first fact wins. A handoff is not
// here: it is the same chat going on, sessions.parent_session_id.
const V15 = `
CREATE TABLE IF NOT EXISTS chat_links (
  session_id TEXT PRIMARY KEY,
  parent_session_id TEXT NOT NULL,
  via TEXT NOT NULL CHECK (via IN ('launch', 'send')),
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_links_by_at ON chat_links(at);
`

// Custom build (battery-idle): two lookups scanned a whole table on every poll — the journal settling
// a chat's older open rows (kind + ref_id) and the ledger reading a conversation's newest draft from
// events (kind + entity_id) — 0.3 s and more of the main thread each time. Indexes only, no data change.
const V16 = `
CREATE INDEX IF NOT EXISTS journal_by_ref ON journal(kind, ref_id);
CREATE INDEX IF NOT EXISTS events_by_entity ON events(kind, entity_id, seq);
`

// Custom build (hq-chat-roles, owner 14.11): the role a chat was launched with (`orca agent launch
// --role`). Its own table: the role is written before the chat is first seen, when its room is unknown.
// Why outside STEPS: an added table needs no version bump, so the build before this one still opens
// the file (a newer user_version is refused) and a rollback keeps HQ+ working.
const SIDE_TABLES = `${OWNER_ASKS_SEEN_TABLE}
CREATE TABLE IF NOT EXISTS chat_roles (
  session_id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('lead', 'sublead', 'worker', 'review')),
  at INTEGER NOT NULL
);
-- Custom build (hq-chat-pin, owner 19.12): chats the owner pinned; cleanup never closes them, nothing is batched.
CREATE TABLE IF NOT EXISTS chat_pins (session_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
-- Custom build (hq-intake-light, owner 25.12): chats opened in HQ for an incoming message that start light.
CREATE TABLE IF NOT EXISTS chat_intake (session_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
-- Custom build (HX T2c): «Always for this» on an Approve card; undo = DROP TABLE outgoing_rules.
CREATE TABLE IF NOT EXISTS outgoing_rules (
  id TEXT PRIMARY KEY,
  service TEXT NOT NULL,
  operation TEXT NOT NULL,
  target TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_from_draft TEXT
);
`

const STEPS: readonly string[] = [
  V1,
  V2,
  V3,
  V4,
  V5,
  V6,
  V7,
  V8,
  V9,
  V10,
  V11,
  V12,
  V13,
  V14,
  V15,
  V16
]

export const PULSE_SCHEMA_VERSION = STEPS.length

/** Brings the database up to PULSE_SCHEMA_VERSION; all steps or none. */
export function migratePulseSchema(db: Database.Database): void {
  const stored = Number(db.pragma('user_version', { simple: true }) ?? 0)
  if (stored > PULSE_SCHEMA_VERSION) {
    // Why: a newer Orca+ wrote this file; writing through an older schema could corrupt it.
    throw new Error(
      `orca-plus-pulse.db is version ${stored}, newer than this build's ${PULSE_SCHEMA_VERSION}`
    )
  }
  if (stored === PULSE_SCHEMA_VERSION) {
    db.exec(
      SIDE_TABLES + CHAT_LEAD_MOVES_TABLE + ROUTER_TABLES + TASK_LOCKS_TABLE + PULSE_HOT_INDEXES
    )
    ensureRouterLogColumns(db)
    ensureWaitingNextColumn(db)
    ensureOutgoingRuleScopeColumn(db)
    return
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const step of STEPS.slice(stored)) {
      db.exec(step)
    }
    db.pragma(`user_version = ${PULSE_SCHEMA_VERSION}`)
    db.exec(
      SIDE_TABLES + CHAT_LEAD_MOVES_TABLE + ROUTER_TABLES + TASK_LOCKS_TABLE + PULSE_HOT_INDEXES
    )
    ensureRouterLogColumns(db)
    ensureWaitingNextColumn(db)
    ensureOutgoingRuleScopeColumn(db)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
