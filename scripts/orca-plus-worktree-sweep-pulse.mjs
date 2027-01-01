// Custom build (worktree-sweep): which worktrees a chat still needs, for
// scripts/orca-plus-worktree-sweep.mjs, read-only: what the chat-close sweep asks the app
// (register-chat-close-worktree-sweep.ts `needed`) from orca-plus-pulse.db, and the persisted chat tabs,
// sleeping ones too, from agent-session-domain.db beside it.
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { real } from './orca-plus-worktree-sweep-git.mjs'

// Why only this variable: the packaged CLI (resources/darwin/bin/orca) picks its app by it; a stock Orca
// terminal exports ORCA_USER_DATA_PATH, which names another profile.
export function defaultPulseDb(env = process.env) {
  const userData =
    env.ORCA_PLUS_USER_DATA_PATH || join(homedir(), 'Library', 'Application Support', 'orca-plus')
  return join(userData, 'orca-plus-pulse.db')
}

// What still waits: the chat (`session`) or the worktree itself, strongest reason first.
const HOLDS = [
  [
    'an open waiting',
    "SELECT agent_session_id AS session, worktree_id AS worktree FROM waitings WHERE status = 'open'"
  ],
  [
    'a draft or approval pending',
    "SELECT CASE WHEN json_valid(payload) THEN json_extract(payload, '$.agentSessionId') END AS session FROM drafts WHERE status = 'pending'"
  ],
  [
    'an open question to the owner',
    "SELECT session_id AS session FROM journal WHERE kind = 'chat.report' AND status = 'open' AND (needs = 'owner' OR needs LIKE 'owner:%')"
  ],
  [
    'a report not yet delivered',
    "SELECT session_id AS session FROM journal WHERE kind = 'chat.report-delivery' AND status = 'open' UNION ALL SELECT ref_id FROM journal WHERE kind = 'chat.report-delivery' AND status = 'open'"
  ],
  [
    'an unfinished plan',
    "SELECT chat.value AS session FROM works, json_each(works.card, '$.chats') AS chat WHERE works.gone_at IS NULL AND works.state != 'done'"
  ]
]

// A worktree id is `<repo id>::<path>`.
const pathOf = (worktreeId) => {
  const at = worktreeId?.indexOf('::') ?? -1
  return at === -1 ? null : real(worktreeId.slice(at + 2))
}

const OPEN_TABS =
  "SELECT json_extract(r.record_json, '$.location.workspaceId') AS worktree FROM agent_session_tabs t JOIN agent_session_records r ON r.session_id = t.session_id WHERE json_valid(r.record_json)"

/** `read` on the database at `file`, opened read-only; throws when it cannot be. */
function query(sqlite, file, read) {
  const db = new sqlite.DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    return read((sql) => db.prepare(sql).all())
  } finally {
    db.close()
  }
}

/** Worktree path → why a chat still needs it; null when a database cannot be read (then nothing goes). */
export function readPulse(file) {
  // Why not a static import: a Node without node:sqlite must keep everything, not fail to start.
  const sqlite = process.getBuiltinModule?.('node:sqlite')
  const domain = join(dirname(file), 'agent-session-domain.db')
  if (!sqlite || !existsSync(file) || !existsSync(domain)) {
    return null
  }
  const holds = new Map()
  const hold = (path, why) => {
    if (path && !holds.has(path)) {
      holds.set(path, why)
    }
  }
  try {
    query(sqlite, file, (all) => {
      const sessions = new Map()
      for (const row of all('SELECT session_id, worktree_id FROM sessions')) {
        sessions.set(row.session_id, pathOf(row.worktree_id))
      }
      for (const [why, sql] of HOLDS) {
        for (const row of all(sql)) {
          hold(pathOf(row.worktree), why)
          hold(sessions.get(row.session), why)
        }
      }
    })
    query(sqlite, domain, (all) => {
      for (const row of all(OPEN_TABS)) {
        hold(pathOf(row.worktree), 'a tab still open')
      }
    })
  } catch {
    return null
  }
  return holds
}
