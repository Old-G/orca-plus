// Custom build (router v4 T1, owner 08.12): a small copy of what the router reads from orca-plus-pulse.db,
// for the replay and `--explain` — never the live file. The source is opened read-only; the copy is a fresh
// Pulse schema in a temp folder with the router's tables filled from the source (events, inbox and feed,
// most of the file, stay behind). Old chats are `claude_<uuid with _>`, newer bare uuids: one spelling.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { tsImport } from 'tsx/esm/api'

export const LIVE_DB = join(homedir(), 'Library/Application Support/orca-plus/orca-plus-pulse.db')

// Why import.meta.dirname (Codex 08.12): a URL's pathname keeps %20 for a space and a /C:/ drive on Windows.
const here = import.meta.dirname
export const load = (path) => tsImport(join(here, '..', path), import.meta.url)

export const norm = (id) =>
  typeof id === 'string' ? id.replace(/^(claude|codex)_/, '').replaceAll('_', '-') : id

const TABLES = [
  'people',
  'sessions',
  'chat_links',
  'chat_roles',
  'chat_lead_moves',
  'lead_handovers',
  'conversations',
  'conversation_messages',
  'decisions',
  'waitings',
  'router_bindings',
  'router_log',
  'router_sends',
  'router_card_routes',
  'router_answer_marks'
]
// The journal is most rows; the router reads only handoffs and chat reports from it.
// Router v4 T3: opens and closes too — the chat event log is filled from them below.
const JOURNAL_KINDS = [
  'session.handoff',
  'session.plan',
  'chat.report',
  'session.open',
  'session.close'
]

const NORM_COLUMNS = {
  sessions: ['session_id', 'parent_session_id'],
  journal: ['session_id', 'ref_id'],
  chat_roles: ['session_id'],
  chat_links: ['session_id', 'parent_session_id'],
  chat_lead_moves: ['session_id', 'to_session_id'],
  conversation_messages: ['session_id'],
  conversations: ['session_id'],
  waitings: ['agent_session_id'],
  router_bindings: ['task', 'chat'],
  router_sends: ['chat'],
  router_log: ['target', 'chosen']
}

/** A PulseCore over a fresh copy of the router's tables; its folder goes when the process ends. */
export async function routerSnapshot(source = LIVE_DB) {
  const dir = mkdtempSync(join(tmpdir(), 'router-v4-'))
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
  // Why a watcher: a signal skips 'exit', and the copy holds people's messages (macOS / Linux only).
  if (process.platform !== 'win32') {
    spawn(
      'sh',
      [
        '-c',
        'while kill -0 "$1" 2>/dev/null; do sleep 2; done; rm -rf "$2"',
        'watch',
        `${process.pid}`,
        dir
      ],
      { detached: true, stdio: 'ignore' }
    ).unref()
  }
  const path = join(dir, 'pulse.db')
  const { PulseCore } = await load('src/main/orca-plus/pulse/pulse-core.ts')
  const fresh = new PulseCore(path)
  fresh.close()
  const db = new DatabaseSync(path)
  db.prepare('ATTACH DATABASE ? AS src').run(`${pathToFileURL(source).href}?mode=ro`)
  db.exec('PRAGMA foreign_keys = OFF')
  const columnsOf = (schema, table) =>
    db
      .prepare(`PRAGMA ${schema}.table_info(${table})`)
      .all()
      .map((row) => row.name)
  db.exec('BEGIN')
  for (const table of [...TABLES, 'journal']) {
    const have = new Set(columnsOf('main', table))
    const cols = columnsOf('src', table).filter((name) => have.has(name))
    if (cols.length === 0) {
      continue
    }
    const list = cols.map((name) => `"${name}"`).join(', ')
    const where =
      table === 'journal' ? ` WHERE kind IN (${JOURNAL_KINDS.map((k) => `'${k}'`).join(', ')})` : ''
    db.exec(`DELETE FROM main.${table}`)
    db.exec(
      `INSERT OR IGNORE INTO main.${table} (${list}) SELECT ${list} FROM src.${table}${where}`
    )
  }
  db.function('norm', (value) => norm(value))
  for (const [table, cols] of Object.entries(NORM_COLUMNS)) {
    for (const col of cols) {
      db.exec(
        `UPDATE OR IGNORE main.${table} SET ${col} = norm(${col}) WHERE ${col} LIKE 'c%\\_%' ESCAPE '\\'`
      )
    }
  }
  // Router v4 T3: the chat event log, filled from the copied tables (ids already in one spelling) — the
  // live file may predate it, and its own rows would carry the old spelling.
  const { CHAT_EVENTS_BACKFILL } = await load(
    'src/main/orca-plus/pulse/pulse-chat-events-backfill.ts'
  )
  db.exec('DELETE FROM main.chat_events')
  // Codex 08.12: the live 👾 events first — they keep the marked message (author, words, thread) the
  // ledger may never have seen; the backfill's own mark rows for the same message are then skipped.
  if (db.prepare("SELECT 1 FROM src.sqlite_master WHERE name = 'chat_events'").get()) {
    db.exec(
      'INSERT OR IGNORE INTO main.chat_events (at, kind, channel, ts, thread_ts, ref, source, detail, dedupe) ' +
        "SELECT at, kind, channel, ts, thread_ts, ref, source, detail, dedupe FROM src.chat_events WHERE kind = 'mark'"
    )
  }
  db.exec(CHAT_EVENTS_BACKFILL)
  db.exec('COMMIT')
  db.exec('DETACH DATABASE src')
  db.close()
  return { core: new PulseCore(path), dir }
}
