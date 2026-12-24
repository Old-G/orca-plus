import type { OgeValue } from '../../kernel/contract'
import type { PulseSource } from '../../read-orca/pulse-source'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { TASK_IDS } from './task-ids'

const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null

/** Tells the part to look again; a fact already known says nothing. */
export function fact(
  tx: OgeTx,
  kind: string,
  id: string,
  query: string,
  ...values: OgeValue[]
): void {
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

/** A chat was here: it wrote, asked or was chosen in this thread. One trace per record. */
export const TRACE = `INSERT INTO works_trace (record, via, thread, chat, at) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT DO UPDATE SET chat = excluded.chat, at = excluded.at
  WHERE chat <> excluded.chat OR at <> excluded.at`

/** The owner's own word, or Orca+'s: this record is for the work of `chat`, whoever wrote it. */
function writtenFor(tx: OgeTx, entity: string, record: string, chat: string | null): void {
  const changed = chat
    ? tx.all(
        `INSERT INTO works_for VALUES (?, ?) ON CONFLICT DO UPDATE SET chat = excluded.chat
         WHERE chat <> excluded.chat RETURNING 1 AS changed`,
        record,
        chat
      )
    : []
  if (changed.length > 0) {
    tx.event('works.for', entity, record, {})
  }
}

function addChoice(tx: OgeTx, row: OgeRow): void {
  const thread = `slack:${row.channel}:${row.thread_ts}`
  const [chat, at] = [String(row.chat), Number(row.at)]
  const id = `choice:${thread}:${at}`
  fact(tx, 'trace', chat, TRACE, id, 'choice', thread, chat, at)
  tx.put('approval', id, {
    kind: 'choice',
    chat_id: chat,
    channel: 'slack',
    target: thread,
    status: 'approved',
    decided_at: at,
    created_at: at
  })
}

/** A move is history: what is known of it does not change. */
function addMove(row: OgeRow, tx: OgeTx): void {
  const chat = String(row.session_id)
  fact(
    tx,
    'move',
    chat,
    'INSERT INTO works_move (chat, lead, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
    chat,
    text(row.to_session_id),
    Number(row.at)
  )
}

const MR_LINK = /([\w.-]+(?:\/[\w.-]+)+?)\/(?:-\/)?(?:merge_requests|pull)\/(\d+)/g

/** Every MR the text links to; a bare «!77» names no repository. */
export const mrsLinked = (text: string): { repo: string; mr: string }[] =>
  Array.from(text.matchAll(MR_LINK), ([, repo, mr]) => ({ repo: repo!, mr: mr! }))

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
    // Why the events first: a chat moved twice keeps only its last move in chat_lead_moves.
    name: 'works_move_event',
    from: 'chat_events t',
    columns: 't.session_id, t.other_session_id AS to_session_id, t.at',
    where: "t.kind = 'lead_move' AND t.session_id IS NOT NULL",
    changedSince: 't.at >= :since',
    apply: addMove
  },
  {
    name: 'works_move',
    from: 'chat_lead_moves t',
    columns: 't.session_id, t.to_session_id, t.at',
    changedSince: 't.at >= :since',
    apply: addMove
  },
  {
    name: 'works_binding',
    from: 'router_bindings t',
    columns: 't.channel, t.ts, t.thread_ts, t.task, t.chat, t.source, t.at',
    where: 'length(t.chat) > 8',
    changedSince: 't.at >= :since',
    apply: (row, tx) => {
      if (row.source === 'choice') {
        addChoice(tx, row)
        return
      }
      const thread = `slack:${row.channel}:${row.thread_ts ?? row.ts}`
      const record = `${thread}#${row.ts}`
      const chat = String(row.chat)
      fact(tx, 'trace', chat, TRACE, record, 'approve', thread, chat, Number(row.at))
      writtenFor(tx, 'message', record, text(row.task))
    }
  },
  {
    // Why the events too: a binding keeps only the last choice of a thread, an event only 60 days.
    name: 'works_choice',
    from: 'chat_events t',
    columns: 't.channel, t.thread_ts, t.session_id AS chat, t.at',
    where: "t.kind = 'bind_choice' AND length(t.session_id) > 8",
    changedSince: 't.at >= :since',
    apply: (row, tx) => addChoice(tx, row)
  },
  {
    name: 'works_approved',
    from: 'decisions t',
    columns: "t.draft_id AS id, json_extract(t.context, '$.workId') AS task",
    where: "t.draft_id IS NOT NULL AND json_extract(t.context, '$.workId') IS NOT NULL",
    changedSince: 't.decided_at >= :since',
    apply: (row, tx) => writtenFor(tx, 'approval', String(row.id), text(row.task))
  },
  {
    // Why by the decision and not by the thread: Orca+ may file a send under another conversation.
    name: 'works_approved_message',
    from: `conversation_messages t JOIN conversations c ON c.id = t.conversation_id
      JOIN decisions d ON d.id = t.decision_id`,
    columns: "c.key || '#' || t.ts AS id, json_extract(d.context, '$.workId') AS task",
    where: "json_extract(d.context, '$.workId') IS NOT NULL AND c.key NOT LIKE 'gmail%'",
    changedSince: 't.at >= :since OR c.last_at >= :since',
    apply: (row, tx) => writtenFor(tx, 'message', String(row.id), text(row.task))
  },
  {
    name: 'works_approved_wait',
    from: 'waitings t JOIN decisions d ON d.id = t.decision_id',
    columns: "t.id, json_extract(d.context, '$.workId') AS task",
    where: "json_extract(d.context, '$.workId') IS NOT NULL",
    changedSince: 't.created_at >= :since OR t.sent_at >= :since',
    apply: (row, tx) => writtenFor(tx, 'wait', String(row.id), text(row.task))
  },
  TASK_IDS,
  {
    name: 'works_mr',
    from: 'journal t',
    columns: "t.id, t.session_id, t.at, COALESCE(t.body, '') || ' ' || t.links AS said",
    where: `t.kind = 'chat.report' AND t.session_id IS NOT NULL AND (instr(t.body, '/merge_requests/') > 0
      OR instr(t.body, '/pull/') > 0 OR instr(t.links, '/merge_requests/') > 0 OR instr(t.links, '/pull/') > 0)`,
    changedSince: 't.at >= :since',
    apply: (row, tx) => {
      for (const { repo, mr } of mrsLinked(String(row.said))) {
        tx.all(
          `INSERT INTO works_mr VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET
             chat = excluded.chat, record = excluded.record, at = excluded.at WHERE excluded.at < at`,
          repo,
          mr,
          String(row.session_id),
          String(row.id),
          Number(row.at)
        )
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
