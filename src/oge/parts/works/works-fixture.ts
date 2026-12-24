import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { createPulseFixture } from '../../run/pulse-fixture'

export const MINUTE = 60_000

/** Orca+'s base as g2 reads it, with short ways to write its records. */
export class WorksFixture {
  readonly db: DatabaseSync
  /** Why an hour back: rows written between two passes carry the present moment. */
  readonly start = Date.now() - 60 * MINUTE

  constructor(path: string) {
    this.db = createPulseFixture(path, 0)
    this.db.exec(`
ALTER TABLE works ADD COLUMN card TEXT;
ALTER TABLE hq_work ADD COLUMN lead TEXT;
ALTER TABLE hq_work ADD COLUMN room TEXT;
ALTER TABLE sessions ADD COLUMN workspace TEXT;
ALTER TABLE decisions ADD COLUMN project TEXT;
ALTER TABLE decisions ADD COLUMN context TEXT;
CREATE TABLE chat_events (id INTEGER PRIMARY KEY, at INTEGER, kind TEXT, session_id TEXT, channel TEXT, thread_ts TEXT);
CREATE TABLE hq_work_roles (work_id TEXT PRIMARY KEY, room TEXT, original TEXT, lead TEXT);
CREATE TABLE task_locks (plan TEXT, row TEXT, session_id TEXT, at INTEGER, PRIMARY KEY (plan, row));
CREATE TABLE lead_handovers (from_lead TEXT PRIMARY KEY, to_lead TEXT, to_session_id TEXT, at INTEGER);
CREATE TABLE chat_lead_moves (chat TEXT, from_lead TEXT, to_lead TEXT, session_id TEXT, to_session_id TEXT,
  at INTEGER, PRIMARY KEY (chat, from_lead));
CREATE TABLE journal (id TEXT PRIMARY KEY, at INTEGER, kind TEXT, session_id TEXT, ref_kind TEXT, ref_id TEXT,
  dedupe_key TEXT);
CREATE TABLE router_bindings (channel TEXT, ts TEXT, thread_ts TEXT, task TEXT, chat TEXT, source TEXT, at INTEGER,
  PRIMARY KEY (channel, ts));`)
  }

  private insert(table: string, row: Record<string, SQLInputValue>): void {
    const names = Object.keys(row)
    this.db
      .prepare(
        `INSERT OR REPLACE INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
      )
      .run(...Object.values(row))
  }

  plan(id: string, key: string, lead: string | null, chats: string[] = []): void {
    this.insert('works', {
      key,
      title: key,
      state: 'going',
      created_at: this.start,
      card: JSON.stringify({ chats })
    })
    this.insert('hq_work', { work_id: id, plan_key: key, lead, room: 'acme' })
  }

  chat(
    id: string,
    options: {
      address?: string
      role?: string
      continues?: string
      launchedBy?: string
      closed?: boolean
      at?: number
    } = {}
  ): void {
    const at = options.at ?? this.start
    this.insert('sessions', {
      session_id: id,
      address: options.address ?? `acme/${id}`,
      agent: 'claude',
      project: 'acme',
      workspace: 'acme',
      state: options.closed ? 'closed' : 'idle',
      opened_at: at,
      last_activity_at: at,
      closed_at: options.closed ? at + MINUTE : null,
      parent_session_id: options.continues ?? null
    })
    if (options.role) {
      this.insert('chat_roles', { session_id: id, role: options.role, at })
    }
    if (options.launchedBy) {
      this.insert('chat_links', {
        session_id: id,
        parent_session_id: options.launchedBy,
        via: 'launch',
        at
      })
    }
  }

  lock(plan: string, row: string, chat: string, at = this.start): void {
    this.insert('task_locks', { plan, row, session_id: chat, at })
  }

  handover(from: string, to: string, at: number): void {
    this.insert('lead_handovers', { from_lead: from, to_lead: `acme/${to}`, to_session_id: to, at })
  }

  /** One of our messages in the Slack thread `C1:<thread>`. */
  sent(thread: string, ts: string, chat: string | null, at: number): void {
    this.insert('conversations', { id: thread, key: `slack:C1:${thread}`, title: 'x', last_at: at })
    this.insert('conversation_messages', {
      conversation_id: thread,
      ts,
      direction: 'out',
      text: 'done',
      at,
      session_id: chat,
      reader: 'sent'
    })
  }

  wait(id: string, chat: string, at = this.start): void {
    this.insert('waitings', {
      id,
      agent_session_id: chat,
      title: id,
      source: 'chat',
      status: 'open',
      created_at: at
    })
  }

  choice(thread: string, chat: string, at: number): void {
    this.insert('chat_events', {
      kind: 'bind_choice',
      session_id: chat,
      channel: 'C1',
      thread_ts: thread,
      at
    })
  }

  /** The owner approved a send of `chat` and chose the work of `task` for it. */
  approved(id: string, thread: string, ts: string, chat: string, task: string, at: number): void {
    this.insert('drafts', {
      id,
      kind: 'message',
      status: 'sent',
      created_at: at,
      updated_at: at,
      payload: JSON.stringify({ service: 'Slack', agentSessionId: chat })
    })
    this.insert('decisions', {
      id: `yes-${id}`,
      kind: 'approve',
      draft_id: id,
      decided_at: at,
      context: JSON.stringify({ workId: task })
    })
    this.sent(thread, ts, chat, at)
    this.insert('router_bindings', {
      channel: 'C1',
      ts,
      thread_ts: thread,
      task,
      chat,
      source: 'approve',
      at
    })
  }

  move(chat: string, lead: string, at: number): void {
    this.insert('chat_lead_moves', {
      chat,
      from_lead: String(at),
      to_lead: lead,
      session_id: chat,
      to_session_id: lead,
      at
    })
  }

  decision(id: string, title: string, at: number, project = 'acme'): void {
    this.insert('decisions', {
      id,
      kind: 'decision',
      title,
      project,
      source: 'agent',
      decided_at: at
    })
  }
}
