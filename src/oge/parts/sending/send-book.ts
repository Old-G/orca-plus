import { randomUUID } from 'node:crypto'
import type { OgeMigration } from '../../kernel/part'
import type { OgeTx } from '../../store/oge-tx'
import type { SendReceipt } from './fake-sender'
import { conversationOf } from './send-conversation'
import type { SendCall, SendVerdict } from './send-request'

export type SendState =
  | 'card'
  | 'approved'
  | 'rejected'
  | 'replaced'
  | 'sending'
  | 'sent'
  | 'unknown'
  | 'failed'

export const SENDING_MIGRATIONS: readonly OgeMigration[] = [
  {
    version: 1,
    // Why the indexes: the base itself refuses a second open ask, and a second send of what already may leave.
    sql: `
CREATE TABLE sending_request (
  id TEXT PRIMARY KEY, asker TEXT NOT NULL, outside INTEGER NOT NULL, call TEXT, needs_card INTEGER NOT NULL,
  service TEXT, operation TEXT, target TEXT, edit_field TEXT, files TEXT NOT NULL,
  asked_hash TEXT NOT NULL, hash TEXT NOT NULL, reason TEXT,
  state TEXT NOT NULL CHECK (state IN
    ('card', 'approved', 'rejected', 'replaced', 'sending', 'sent', 'unknown', 'failed')),
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER);
CREATE UNIQUE INDEX sending_open ON sending_request(asked_hash)
  WHERE state IN ('card', 'approved', 'sending', 'unknown');
CREATE UNIQUE INDEX sending_leaving ON sending_request(hash) WHERE state IN ('approved', 'sending', 'unknown');
CREATE INDEX sending_by_state ON sending_request(state);
CREATE TABLE sending_ask (key TEXT PRIMARY KEY, request_id TEXT NOT NULL, hash TEXT NOT NULL);`
  }
]

export type SendRecord = {
  id: string
  state: SendState
  asker: string
  /** Not a chat Orca+ knows. */
  outside: boolean
  /** Dropped once the request is over: a command may carry a key. */
  call: SendCall | null
  needsCard: boolean
  service: string
  operation: string
  target: string | null
  editField: string | null
  files: { path: string; sha256: string }[]
  /** What the chat asked for; `hash` is what the card shows and the yes covers. */
  askedHash: string
  hash: string
  /** The same content already went out, or may have, under this request. */
  repeatOf: string | null
  reason: string | null
}

type NewSend = {
  asker: string
  call: SendCall
  verdict: SendVerdict
  files: readonly { path: string; sha256: string }[]
  hash: string
}

const APPROVAL_STATUS: Partial<Record<SendState, string>> = {
  approved: 'approved',
  rejected: 'rejected',
  replaced: 'replaced'
}

// Why read each time: the same words may leave under another request while a card is still open.
const SELECT = `SELECT r.*, (SELECT o.id FROM sending_request o
  WHERE o.id <> r.id AND (o.hash = r.hash OR o.asked_hash = r.hash) AND o.state IN ('sent', 'unknown')
  ORDER BY o.rowid DESC LIMIT 1) AS repeat_of FROM sending_request r`

/** The rows of the door. Every method runs inside the caller's transaction. */
export class SendBook {
  constructor(private readonly tx: OgeTx) {}

  private one(query: string, ...values: string[]): SendRecord | null {
    const row = this.tx.all(query, ...values)[0]
    if (!row) {
      return null
    }
    const text = (name: string): string | null => (row[name] === null ? null : String(row[name]))
    return {
      id: String(row.id),
      state: String(row.state) as SendState,
      asker: String(row.asker),
      outside: row.outside === 1,
      call: row.call === null ? null : (JSON.parse(String(row.call)) as SendCall),
      needsCard: row.needs_card === 1,
      service: String(row.service),
      operation: String(row.operation),
      target: text('target'),
      editField: text('edit_field'),
      files: JSON.parse(String(row.files)) as SendRecord['files'],
      askedHash: String(row.asked_hash),
      hash: String(row.hash),
      repeatOf: text('repeat_of'),
      reason: text('reason')
    }
  }

  get(id: string): SendRecord | null {
    return this.one(`${SELECT} WHERE r.id = ?`, id)
  }

  asked(key: string): SendRecord | null {
    return this.one(`${SELECT} JOIN sending_ask a ON a.request_id = r.id WHERE a.key = ?`, key)
  }

  /** The open request for this content, asked for or worded by the owner; one on its way comes first. */
  open(hash: string): SendRecord | null {
    return this.one(
      `${SELECT} WHERE (r.asked_hash = ? OR r.hash = ?) AND r.state IN ('card', 'approved', 'sending', 'unknown')
       ORDER BY r.state = 'card'`,
      hash,
      hash
    )
  }

  /** The request under which exactly this may already leave. */
  leaving(hash: string): SendRecord | null {
    return this.one(
      `${SELECT} WHERE r.hash = ? AND r.state IN ('approved', 'sending', 'unknown')`,
      hash
    )
  }

  idsIn(state: SendState): string[] {
    return this.tx
      .all('SELECT id FROM sending_request WHERE state = ? ORDER BY created_at, rowid', state)
      .map((row) => String(row.id))
  }

  /** Whether this ask was made for this very content: its request may have begun with other words. */
  askedFor(key: string, hash: string): boolean {
    return this.tx.all('SELECT 1 FROM sending_ask WHERE key = ? AND hash = ?', key, hash).length > 0
  }

  /** From now on this ask means that request. Returns how many asks still mean the one it left. */
  point(key: string, id: string, hash: string): number {
    const before = this.asked(key)?.id
    this.tx.db
      .prepare(
        'INSERT INTO sending_ask VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET request_id = excluded.request_id, hash = excluded.hash'
      )
      .run(key, id, hash)
    return before ? this.askers(before) : 0
  }

  private askers(id: string): number {
    return Number(
      this.tx.all('SELECT COUNT(*) AS n FROM sending_ask WHERE request_id = ?', id)[0]?.n
    )
  }

  moveAsks(from: string, to: string, hash: string): void {
    this.tx.db
      .prepare('UPDATE sending_ask SET request_id = ?, hash = ? WHERE request_id = ?')
      .run(to, hash, from)
  }

  add({ asker, call, verdict, files, hash }: NewSend): string {
    const id = `oge:${randomUUID()}`
    const { action, needsCard, isMessage } = verdict
    const chat = this.tx.get('chat', asker)
    const now = this.tx.now()
    this.tx.db
      .prepare(
        `INSERT INTO sending_request (id, asker, outside, call, needs_card, service, operation, target, edit_field,
           files, asked_hash, hash, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        asker,
        chat ? 0 : 1,
        JSON.stringify(call),
        needsCard ? 1 : 0,
        action.service,
        action.operation,
        action.target,
        action.editField,
        JSON.stringify(files.map(({ path, sha256 }) => ({ path, sha256 }))),
        hash,
        hash,
        needsCard ? 'card' : 'approved',
        now
      )
    const shared = {
      chat_id: asker,
      work_id: chat?.work_id == null ? null : String(chat.work_id),
      channel: action.service,
      // Why none for a command: it may carry a key; the card reads it from this part's own row.
      body: call.toolName === 'Bash' ? null : action.body
    }
    this.tx.put('approval', id, {
      ...shared,
      kind: 'send',
      operation: action.operation,
      target: call.toolName === 'Bash' ? null : action.target,
      tool_name: call.toolName,
      content_hash: hash,
      status: needsCard ? 'pending' : 'approved',
      ...(needsCard ? {} : { decided_by: 'rule', decided_at: now }),
      created_at: now
    })
    if (isMessage) {
      this.tx.put('message', id, {
        ...shared,
        direction: 'out',
        idempotency_key: id,
        status: 'queued',
        at: now
      })
    }
    return id
  }

  /** The owner's own wording takes the place of the chat's; the yes covers that. */
  edit(record: SendRecord, call: SendCall, hash: string, text: string): void {
    this.tx.db
      .prepare('UPDATE sending_request SET call = ?, hash = ? WHERE id = ?')
      .run(JSON.stringify(call), hash, record.id)
    const secret = call.toolName === 'Bash'
    this.tx.put('approval', record.id, { content_hash: hash, edited_body: secret ? null : text })
    if (this.tx.get('message', record.id)) {
      this.tx.put('message', record.id, { body: secret ? null : text })
    }
  }

  decided(id: string, by: string): void {
    this.tx.put('approval', id, { decided_by: by, decided_at: this.tx.now() })
  }

  /** Each letter leaves later than the one before it: an answer goes to whoever wrote there last.
   *  Why only a second ahead: a clock once set far wrong must not drag every later letter with it. */
  private leavesAt(): number {
    const now = this.tx.now()
    const last = this.tx.all(
      'SELECT MAX(started_at) AS at FROM sending_request WHERE started_at BETWEEN ? AND ?',
      now,
      now + 1000
    )[0]?.at
    return last == null ? now : Number(last) + 1
  }

  /** Moves the request only from one of the named states. False → someone else was first. */
  move(
    id: string,
    from: readonly SendState[],
    to: SendState,
    detail: { reason?: string; receipt?: SendReceipt } = {}
  ): boolean {
    const now = to === 'sending' ? this.leavesAt() : this.tx.now()
    const over = !['card', 'approved', 'sending', 'unknown'].includes(to)
    // Why read first: the request drops its call once it is over.
    const call = to === 'sent' ? this.get(id)?.call : null
    const moved = this.tx.db
      .prepare(
        `UPDATE sending_request SET state = ?, reason = ?, call = CASE WHEN ? THEN NULL ELSE call END,
           started_at = CASE WHEN ? THEN ? ELSE started_at END, finished_at = CASE WHEN ? THEN ? END
         WHERE id = ? AND state IN (${from.map(() => '?').join(', ')})`
      )
      .run(
        to,
        detail.reason ?? null,
        over ? 1 : 0,
        to === 'sending' ? 1 : 0,
        now,
        over ? 1 : 0,
        now,
        id,
        ...from
      )
    if (moved.changes === 0) {
      return false
    }
    const isMessage = this.tx.get('message', id) !== undefined
    const status = APPROVAL_STATUS[to]
    this.tx.put('approval', id, {
      ...(status ? { status } : {}),
      ...(to === 'sending' ? { released_at: now } : {}),
      ...(to === 'sent' && isMessage ? { sent_message_id: id } : {})
    })
    if (isMessage) {
      const stopped = to === 'rejected' || to === 'replaced'
      this.tx.put('message', id, {
        status: stopped ? 'failed' : to === 'approved' ? 'queued' : to,
        // Why: a card may wait for days, and an answer is for whoever wrote there last.
        ...(to === 'sending' ? { at: now } : {}),
        ...(detail.receipt
          ? { external_id: detail.receipt.externalId, url: detail.receipt.url }
          : {}),
        // Why only now: a letter that never left is no trace of the chat in that place.
        ...(call ? conversationOf(call, detail.receipt ?? null) : {})
      })
    }
    this.tx.event(`send.${to}`, 'approval', id, detail.reason ? { reason: detail.reason } : {})
    return true
  }
}
