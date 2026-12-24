import { DatabaseSync } from 'node:sqlite'
import type { OgeTx } from '../../store/oge-tx'

const REOPENED_AFTER_MS = 10 * 60 * 1000
const NOW = '(SELECT at FROM temp.moment)'

/** Each table as it stood at the moment; `temp` names win over the real ones, so the readers need no change. */
const VIEWS: Record<string, string> = {
  sessions: `SELECT s.rowid AS rowid, s.session_id, s.address, s.agent, s.worktree_id, s.workspace, s.project,
      s.opened_at, s.parent_session_id, MIN(s.last_activity_at, ${NOW}) AS last_activity_at,
      (SELECT x.closed FROM temp.shut x WHERE x.chat = s.session_id AND x.closed <= ${NOW}
         AND x.reopened > ${NOW}) AS closed_at,
      CASE WHEN EXISTS (SELECT 1 FROM temp.shut x WHERE x.chat = s.session_id AND x.closed <= ${NOW}
         AND x.reopened > ${NOW}) THEN 'closed' WHEN s.state = 'closed' THEN 'done' ELSE s.state END AS state
    FROM main.sessions s WHERE s.opened_at <= ${NOW}`,
  works: `SELECT w.rowid AS rowid, w.key, w.title, w.goal_text, w.goal_source, w.state, w.state_why, w.plan_path,
      w.created_at, w.updated_at, CASE WHEN w.gone_at <= ${NOW} THEN w.gone_at END AS gone_at,
      json_object('chats', (SELECT json_group_array(j.value) FROM json_each(w.card, '$.chats') j
         JOIN main.sessions s ON s.session_id = j.value WHERE s.opened_at <= ${NOW})) AS card
    FROM main.works w WHERE w.created_at <= ${NOW}`,
  hq_work: `SELECT h.rowid AS rowid, h.work_id, h.plan_key, h.room, (SELECT l.chat FROM temp.led l
       WHERE l.work_id = h.work_id AND l.since <= ${NOW} ORDER BY l.since DESC LIMIT 1) AS lead
    FROM main.hq_work h`,
  // Why the event and not the row: a wait goes over to the next chat, and the row then names that one.
  waitings: `SELECT w.rowid AS rowid, w.id, w.direction, w.person_id, w.title, w.detail, w.expects, w.source,
      w.source_ref, w.due_at, w.next_action, w.conversation_id, w.decision_id, w.created_at,
      COALESCE((SELECT j.session_id FROM main.journal j WHERE j.kind = 'waiting.open' AND j.ref_id = w.id),
        (SELECT s.session_id FROM main.sessions s WHERE s.session_id = w.agent_session_id
           AND s.opened_at <= w.created_at)) AS agent_session_id,
      CASE WHEN w.sent_at <= ${NOW} THEN w.sent_at END AS sent_at,
      CASE WHEN w.replied_at <= ${NOW} THEN w.reply_ts END AS reply_ts,
      CASE WHEN w.replied_at <= ${NOW} THEN w.reply_author_id END AS reply_author_id,
      CASE WHEN w.resolved_at > ${NOW} THEN 'open' ELSE w.status END AS status,
      CASE WHEN w.resolved_at <= ${NOW} THEN w.resolved_at END AS resolved_at,
      CASE WHEN w.resolved_at <= ${NOW} THEN w.resolution END AS resolution
    FROM main.waitings w WHERE w.created_at <= ${NOW}`,
  // Why the events and not the table: there a lead keeps only the last one it handed over to.
  lead_handovers: `SELECT e.id AS rowid, json_extract(e.detail, '$.fromLead') AS from_lead,
      json_extract(e.detail, '$.toLead') AS to_lead, e.session_id AS to_session_id, e.at
    FROM main.chat_events e WHERE e.kind = 'lead_handover' AND e.session_id IS NOT NULL AND e.at <= ${NOW}`,
  ...Object.fromEntries(
    [
      ['chat_roles', 'at'],
      ['chat_links', 'at'],
      ['chat_events', 'at'],
      ['chat_lead_moves', 'at'],
      ['task_locks', 'at'],
      ['journal', 'at'],
      ['router_bindings', 'at'],
      ['decisions', 'decided_at'],
      ['conversation_messages', 'at']
    ].map(([table, at]) => [
      table,
      `SELECT t.rowid AS rowid, t.* FROM main.${table} t WHERE t.${at} <= ${NOW}`
    ])
  )
}

export type LedSince = { work: string; chat: string; since: number }

/** When each chat began to lead each work, by the dated records OGE holds. */
export function ledSince(tx: OgeTx): LedSince[] {
  return tx
    .all(
      `SELECT l.work_id, l.chat, MAX(COALESCE(l.since, 0), COALESCE(c.opened_at, 0)) AS since
       FROM works_lead l JOIN chat c ON c.id = l.chat`
    )
    .map((row) => ({ work: String(row.work_id), chat: String(row.chat), since: Number(row.since) }))
}

/** When each chat was closed, and until when: one opened again is closed until it is seen at work. */
function closings(db: DatabaseSync, chat: string, closedAt: number | null): [number, number][] {
  const at = db
    .prepare("SELECT at FROM main.chat_events WHERE kind = 'close' AND session_id = ? ORDER BY at")
    .all(chat)
    .map((row) => Number(row.at))
  const last = at.at(-1)
  if (closedAt !== null && (last === undefined || closedAt > last + REOPENED_AFTER_MS)) {
    at.push(closedAt)
  }
  // Why its own turns: a letter is also filed under a chat that is closed and never reads it.
  // Codex leaves no record of a turn it began, so there the letter that woke it is the first sign.
  const work = db.prepare(
    `SELECT MIN(at) AS at FROM main.journal WHERE session_id = ? AND at > ? AND at < ? AND (kind = 'chat.effort'
       OR (kind = 'chat.report' AND source IN ('chat-finished', 'chat-report'))
       OR (kind = 'chat.message' AND source = 'chat-send'
         AND (SELECT agent FROM main.sessions WHERE session_id = journal.session_id) = 'codex'))`
  )
  return at.map((closed, i) => {
    const next = at[i + 1]
    const again =
      next === undefined && closedAt !== null
        ? null
        : work.get(chat, closed + REOPENED_AFTER_MS, next ?? Number.MAX_SAFE_INTEGER)?.at
    return [closed, Number(again ?? next ?? Number.MAX_SAFE_INTEGER)]
  })
}

/** Orca+'s base read only, as it was at a moment: nothing that came later is seen through it. */
export class PulseMoment {
  readonly db: DatabaseSync

  constructor(path: string, led: readonly LedSince[]) {
    this.db = new DatabaseSync(path, { readOnly: true, timeout: 2000 })
    this.db.exec(`PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16384;
CREATE TEMP TABLE moment (at INTEGER NOT NULL);
INSERT INTO moment VALUES (0);
CREATE TEMP TABLE led (work_id TEXT, chat TEXT, since INTEGER);
CREATE TEMP TABLE shut (chat TEXT, closed INTEGER, reopened INTEGER);
CREATE INDEX temp.shut_by_chat ON shut(chat);`)
    const lead = this.db.prepare('INSERT INTO temp.led VALUES (?, ?, ?)')
    led.forEach(({ work, chat, since }) => lead.run(work, chat, since))
    const shut = this.db.prepare('INSERT INTO temp.shut VALUES (?, ?, ?)')
    const chats = this.db.prepare('SELECT session_id, closed_at FROM main.sessions').all()
    for (const row of chats) {
      const chat = String(row.session_id)
      const closedAt = row.closed_at === null ? null : Number(row.closed_at)
      closings(this.db, chat, closedAt).forEach((span) => shut.run(chat, ...span))
    }
    for (const [name, select] of Object.entries(VIEWS)) {
      this.db.exec(`CREATE TEMP VIEW ${name} AS ${select}`)
    }
  }

  moveTo(at: number): void {
    this.db.prepare('UPDATE temp.moment SET at = ?').run(at)
  }

  close(): void {
    this.db.close()
  }
}
