import type { OgeValue } from '../../kernel/contract'
import type { PulseSource } from '../../read-orca/pulse-source'
import type { OgeRow, OgeTx } from '../../store/oge-tx'

const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null

/** Tells the part to look again; a fact already known says nothing. */
function fact(tx: OgeTx, kind: string, id: string, query: string, ...values: OgeValue[]): void {
  if (tx.all(`${query} RETURNING 1 AS changed`, ...values).length > 0) {
    tx.event(`works.${kind}`, 'chat', id, {})
  }
}

function readPlan(row: OgeRow, tx: OgeTx): void {
  const work = tx.all('SELECT id FROM work WHERE key = ?', String(row.plan_key))[0]?.id
  if (!work) {
    return // the works source failed this time; the next pass reads this table again
  }
  const changed = tx.all(
    `INSERT INTO works_plan VALUES (?, ?, ?, ?) ON CONFLICT (work_id) DO UPDATE SET
       lead = excluded.lead, room = excluded.room, chats = excluded.chats
     WHERE lead IS NOT excluded.lead OR room IS NOT excluded.room OR chats <> excluded.chats
     RETURNING 1 AS changed`,
    String(work),
    text(row.lead),
    text(row.room),
    String(row.chats)
  )
  if (changed.length > 0) {
    tx.event('works.plan', 'work', String(work), {})
  }
}

const HANDOVER = `INSERT INTO works_handover VALUES (?, ?, ?, ?) ON CONFLICT (from_ref, to_chat)
  DO UPDATE SET to_ref = COALESCE(excluded.to_ref, to_ref), at = excluded.at WHERE excluded.at > at`
const PLAN_HANDOVER = `'session.plan:lead-handover:' || t.session_id || ':' || t.ref_id`

/** The records a chat's work follows from. Rows Orca+ later deletes stay here: they are history. */
export const WORK_SOURCES: readonly PulseSource[] = [
  {
    name: 'works_plan',
    from: `hq_work t JOIN works w ON w.key = t.plan_key LEFT JOIN hq_work_roles r ON r.work_id = t.work_id`,
    columns: `t.plan_key, COALESCE(r.lead, t.lead) AS lead, t.room,
      COALESCE(json_extract(w.card, '$.chats'), '[]') AS chats`,
    apply: readPlan
  },
  {
    name: 'works_origin',
    from: 'sessions t LEFT JOIN chat_links l ON l.session_id = t.session_id',
    columns: `t.session_id, t.parent_session_id, t.workspace, t.opened_at, l.at,
      CASE WHEN l.via = 'launch' THEN l.parent_session_id END AS launched_by`,
    changedSince: 't.last_activity_at >= :since OR t.opened_at >= :since OR l.at >= :since',
    apply: (row, tx) =>
      fact(
        tx,
        'origin',
        String(row.session_id),
        `INSERT INTO works_origin VALUES (?, ?, ?, ?, ?) ON CONFLICT (chat) DO UPDATE SET
           continues = excluded.continues, launched_by = excluded.launched_by, at = excluded.at,
           room = excluded.room
         WHERE continues IS NOT excluded.continues OR launched_by IS NOT excluded.launched_by
           OR room IS NOT excluded.room`,
        String(row.session_id),
        row.parent_session_id === row.session_id ? null : text(row.parent_session_id),
        row.launched_by === row.session_id ? null : text(row.launched_by),
        Number(row.at ?? row.opened_at),
        text(row.workspace)
      )
  },
  {
    name: 'works_lock',
    from: 'task_locks t',
    columns: 't.plan, t.row AS line, t.session_id, t.at',
    changedSince: 't.at >= :since',
    apply: (row, tx) =>
      fact(
        tx,
        'lock',
        String(row.session_id),
        `INSERT INTO works_lock SELECT ?, id, ?, ? FROM work WHERE key = ?
         ON CONFLICT DO UPDATE SET at = excluded.at WHERE excluded.at > at`,
        String(row.session_id),
        String(row.line),
        Number(row.at),
        String(row.plan)
      )
  },
  {
    name: 'works_handover',
    from: 'lead_handovers t',
    columns: 't.from_lead, t.to_lead, t.to_session_id, t.at',
    changedSince: 't.at >= :since',
    apply: (row, tx) =>
      text(row.to_session_id) &&
      fact(
        tx,
        'handover',
        String(row.to_session_id),
        HANDOVER,
        String(row.from_lead),
        String(row.to_session_id),
        text(row.to_lead),
        Number(row.at)
      )
  },
  {
    name: 'works_plan_handover',
    from: 'journal t',
    columns: 't.session_id, t.ref_id, t.at',
    where: `t.kind = 'session.plan' AND t.ref_kind = 'session' AND t.dedupe_key = ${PLAN_HANDOVER}
      AND t.ref_id <> t.session_id`,
    changedSince: 't.at >= :since',
    apply: (row, tx) =>
      fact(
        tx,
        'handover',
        String(row.ref_id),
        HANDOVER,
        String(row.session_id),
        String(row.ref_id),
        null,
        Number(row.at)
      )
  },
  {
    name: 'works_move',
    from: 'chat_lead_moves t',
    columns: 't.session_id, t.to_session_id, t.at',
    changedSince: 't.at >= :since',
    apply: (row, tx) =>
      fact(
        tx,
        'move',
        String(row.session_id),
        `INSERT INTO works_move VALUES (?, ?, ?) ON CONFLICT (chat) DO UPDATE SET
           lead = excluded.lead, at = excluded.at
         WHERE excluded.at >= at AND (lead IS NOT excluded.lead OR at <> excluded.at)`,
        String(row.session_id),
        text(row.to_session_id),
        Number(row.at)
      )
  },
  {
    name: 'works_binding',
    from: 'router_bindings t',
    columns: 't.channel, t.ts, t.thread_ts, t.chat, t.source, t.at',
    where: 'length(t.chat) > 8',
    changedSince: 't.at >= :since',
    apply: (row, tx) => {
      const thread = `slack:${row.channel}:${row.thread_ts ?? row.ts}`
      const [chat, at] = [String(row.chat), Number(row.at)]
      fact(tx, 'trace', chat, TRACE, thread, chat, String(row.source), at)
      if (row.source === 'choice') {
        tx.put('approval', `choice:${thread}:${at}`, {
          kind: 'choice',
          chat_id: chat,
          channel: 'slack',
          target: thread,
          status: 'approved',
          decided_at: at,
          created_at: at
        })
      }
    }
  },
  {
    name: 'works_decision',
    from: 'decisions t',
    columns: 't.id, t.project, t.title, t.body, t.decided_at',
    where: "t.kind = 'decision'",
    changedSince: 't.decided_at >= :since',
    apply: (row, tx) =>
      fact(
        tx,
        'decision',
        String(row.id),
        'INSERT OR IGNORE INTO works_decision VALUES (?, ?, ?, ?, ?)',
        String(row.id),
        text(row.project),
        text(row.title),
        text(row.body),
        Number(row.decided_at)
      )
  }
]

/** A chat was here: it wrote, asked or was chosen in this thread. */
export const TRACE = `INSERT INTO works_trace (thread, chat, via, at) VALUES (?, ?, ?, ?)
  ON CONFLICT DO UPDATE SET at = excluded.at WHERE excluded.at > at`
