// Custom build (worktree-sweep): which worktrees a chat still waits in, for
// scripts/orca-plus-worktree-sweep.mjs — read-only from orca-plus-pulse.db, the same things the chat-close
// sweep asks the app (register-chat-close-worktree-sweep.ts `needed`).
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { real } from './orca-plus-worktree-sweep-git.mjs'

/** The pulse database of the app that runs the sweep, else of the installed Orca+. */
export function defaultPulseDb(env = process.env, platform = process.platform) {
  const appData =
    platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support')
      : (env.APPDATA ?? env.XDG_CONFIG_HOME ?? join(homedir(), '.config'))
  const userData =
    env.ORCA_USER_DATA_PATH || env.ORCA_PLUS_USER_DATA_PATH || join(appData, 'orca-plus')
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
    "SELECT session_id AS session FROM journal WHERE kind = 'chat.report' AND status = 'open' AND needs = 'owner'"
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

/** Worktree path → why a chat of it still waits; null when the database cannot be read (then nothing goes). */
export function readPulse(file) {
  // Why not a static import: a Node without node:sqlite must keep everything, not fail to start.
  const sqlite = process.getBuiltinModule?.('node:sqlite')
  if (!sqlite || !existsSync(file)) {
    return null
  }
  let db = null
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 10000')
    const sessions = new Map()
    for (const row of db.prepare('SELECT session_id, worktree_id FROM sessions').all()) {
      sessions.set(row.session_id, pathOf(row.worktree_id))
    }
    const holds = new Map()
    for (const [why, sql] of HOLDS) {
      for (const row of db.prepare(sql).all()) {
        for (const path of [pathOf(row.worktree), sessions.get(row.session)]) {
          if (path && !holds.has(path)) {
            holds.set(path, why)
          }
        }
      }
    }
    return holds
  } catch {
    return null
  } finally {
    db?.close()
  }
}
