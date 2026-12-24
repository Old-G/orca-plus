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
ALTER TABLE conversation_messages ADD COLUMN decision_id TEXT;
ALTER TABLE waitings ADD COLUMN decision_id TEXT;
ALTER TABLE waitings ADD COLUMN sent_at INTEGER;
CREATE TABLE chat_events (id INTEGER PRIMARY KEY, at INTEGER, kind TEXT, session_id TEXT, other_session_id TEXT,
  channel TEXT, thread_ts TEXT);
CREATE TABLE hq_work_roles (work_id TEXT PRIMARY KEY, room TEXT, original TEXT, lead TEXT);
CREATE TABLE task_locks (plan TEXT, row TEXT, session_id TEXT, at INTEGER, PRIMARY KEY (plan, row));
CREATE TABLE lead_handovers (from_lead TEXT PRIMARY KEY, to_lead TEXT, to_session_id TEXT, at INTEGER);
CREATE TABLE chat_lead_moves (chat TEXT, from_lead TEXT, to_lead TEXT, session_id TEXT, to_session_id TEXT,
  at INTEGER, PRIMARY KEY (chat, from_lead));
CREATE TABLE journal (id TEXT PRIMARY KEY, at INTEGER, kind TEXT, session_id TEXT, ref_kind TEXT, ref_id TEXT,
  dedupe_key TEXT, source TEXT, body TEXT, links TEXT NOT NULL DEFAULT '[]');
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
  sent(thread: string, ts: string, chat: string | null, at: number, decision?: string): void {
    this.insert('conversations', { id: thread, key: `slack:C1:${thread}`, title: 'x', last_at: at })
    this.insert('conversation_messages', {
      conversation_id: thread,
      ts,
      direction: 'out',
      text: 'done',
      at,
      session_id: chat,
      decision_id: decision ?? null,
      reader: 'sent'
    })
  }

  wait(id: string, chat: string, at = this.start, decision?: string): void {
    this.insert('waitings', {
      id,
      agent_session_id: chat,
      title: id,
      source: 'chat',
      status: 'open',
      created_at: at,
      decision_id: decision ?? null
    })
  }

  report(chat: string, body: string, at: number): void {
    this.insert('journal', { id: `r${at}`, at, kind: 'chat.report', session_id: chat, body })
  }

  /** The event is kept for 60 days; the binding, one per thread, for good. */
  choice(thread: string, chat: string, at: number, kept: 'both' | 'binding' = 'both'): void {
    this.insert('router_bindings', {
      channel: 'C1',
      ts: `choice:${thread}`,
      thread_ts: thread,
      task: chat,
      chat,
      source: 'choice',
      at
    })
    if (kept === 'both') {
      this.insert('chat_events', {
        kind: 'bind_choice',
        session_id: chat,
        channel: 'C1',
        thread_ts: thread,
        at
      })
    }
  }

  /** The owner approved a send of `chat` and chose the work of `task`; Orca+ filed it under `thread`. */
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
      kind: 'approval',
      draft_id: id,
      decided_at: at,
      context: JSON.stringify({ workId: task })
    })
    this.sent(thread, ts, chat, at, `yes-${id}`)
  }

  /** As in Orca+: every move is an event, the table holds the last one. */
  move(chat: string, lead: string | null, at: number): void {
    this.db.prepare('DELETE FROM chat_lead_moves WHERE chat = ?').run(chat)
    this.insert('chat_lead_moves', {
      chat,
      from_lead: 'before',
      to_lead: lead ?? 'none',
      session_id: chat,
      to_session_id: lead ?? '',
      at
    })
    this.insert('chat_events', { kind: 'lead_move', session_id: chat, other_session_id: lead, at })
  }

  /** The owner approved a comment in a ClickUp task: the record holds both ids of it. */
  approvedInTask(taskId: string, taskUrl: string, at: number): void {
    this.insert('decisions', {
      id: `task-${taskUrl}`,
      kind: 'approval',
      decided_at: at,
      context: JSON.stringify({ taskId, taskUrl })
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
