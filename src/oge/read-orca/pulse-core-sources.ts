import type { OgeFields, OgeValue } from '../kernel/contract'
import type { OgeRow, OgeTx } from '../store/oge-tx'
import type { PulseSource } from './pulse-source'

const value = (row: OgeRow, name: string): OgeValue => {
  const cell = row[name]
  return typeof cell === 'string' || typeof cell === 'number' ? cell : null
}
const pick = (row: OgeRow, names: readonly string[]): Record<string, OgeValue> =>
  Object.fromEntries(names.map((name) => [name, value(row, name)]))

const PERSON = ['name', 'slack_user_id', 'clickup_user_id', 'role', 'notes']
const CHAT = [
  'address',
  'agent',
  'role',
  'parent_id',
  'project',
  'cwd',
  'state',
  'opened_at',
  'last_activity_at',
  'closed_at'
]
const WORK = [
  'key',
  'title',
  'goal',
  'goal_source',
  'state',
  'state_why',
  'plan_path',
  'created_at',
  'updated_at',
  'closed_at'
]
const WAIT = [
  'direction',
  'person_id',
  'chat_id',
  'title',
  'detail',
  'expects',
  'source_url',
  'status',
  'due_at',
  'next_action',
  'resolution',
  'created_at',
  'resolved_at'
]

// Why no mail: Orca+ forgets letters after 30 days, and a copy here would outlive that. So a card's text
// and target are taken only from the services named here.
const COPIED_SERVICES = "'slack', 'clickup', 'gitlab', 'github', 'github/gitlab'"
const COPIED = `lower(json_extract(t.payload, '$.service')) IN (${COPIED_SERVICES})`
const NOT_MAIL = "NOT LIKE 'gmail%'"

const HOLDS_WORK = ['chat', 'message', 'wait', 'approval', 'evidence']

/** The first OGE made up `plan:<key>` ids, and a rollback brings it back: hand all they hold to the real id. */
function adoptWork(tx: OgeTx, madeUp: string, id: string, fields: OgeFields): void {
  const told = tx.all(
    "SELECT * FROM event WHERE entity = 'work' AND entity_id = ? AND kind <> 'work.added' ORDER BY seq",
    madeUp
  )
  tx.db.prepare("DELETE FROM event WHERE entity = 'work' AND entity_id = ?").run(madeUp)
  tx.db.prepare('DELETE FROM work WHERE id = ?').run(madeUp)
  tx.put('work', id, fields)
  for (const table of HOLDS_WORK) {
    tx.db.prepare(`UPDATE ${table} SET work_id = ? WHERE work_id = ?`).run(id, madeUp)
  }
  for (const end of ['from', 'to']) {
    tx.db
      .prepare(
        `UPDATE OR REPLACE link SET ${end}_id = ? WHERE ${end}_type = 'work' AND ${end}_id = ?`
      )
      .run(id, madeUp)
  }
  // Told again as new events: the parts are already past the old ones.
  const again = tx.db.prepare(
    'INSERT INTO event (at, actor, kind, entity, entity_id, payload, dedupe_key) VALUES (?, ?, ?, ?, ?, ?, ?)'
  )
  for (const event of told) {
    again.run(event.at, event.actor, event.kind, 'work', id, event.payload, event.dedupe_key)
  }
}

/** People, works, chats, waits, messages and cards. `work_id` is never written here: it belongs to G2. */
export const CORE_SOURCES: readonly PulseSource[] = [
  {
    name: 'people',
    from: 'people t',
    columns: `t.id, ${PERSON.map((name) => `t.${name}`).join(', ')}`,
    apply: (row, tx) => tx.put('person', String(row.id), pick(row, PERSON))
  },
  {
    name: 'works',
    from: 'works t LEFT JOIN hq_work h ON h.plan_key = t.key',
    columns: `h.work_id, t.key, t.title, t.goal_text AS goal, t.goal_source, t.state, t.state_why, t.plan_path,
      t.created_at, t.updated_at, t.gone_at AS closed_at`,
    // Why: a renamed plan leaves its old key behind with no id; the id lives on under the new key.
    where: 'h.work_id IS NOT NULL',
    apply: (row, tx) => {
      const id = String(row.work_id)
      const holder = tx.all('SELECT id FROM work WHERE key = ?', String(row.key))[0]?.id
      if (typeof holder === 'string' && holder.startsWith('plan:')) {
        adoptWork(tx, holder, id, pick(row, WORK))
        return
      }
      if (holder && holder !== id) {
        tx.put('work', String(holder), { key: null })
      }
      tx.put('work', id, pick(row, WORK))
    }
  },
  {
    name: 'sessions',
    from: `sessions t LEFT JOIN chat_roles r ON r.session_id = t.session_id
      LEFT JOIN chat_links l ON l.session_id = t.session_id`,
    columns: `t.session_id, t.address, t.agent, r.role, t.project, t.worktree_id AS cwd, t.state, t.opened_at,
      COALESCE(l.parent_session_id, t.parent_session_id) AS parent_id, l.via, l.at AS linked_at,
      t.last_activity_at, t.closed_at`,
    changedSince: `t.last_activity_at >= :since OR t.opened_at >= :since OR t.closed_at >= :since
      OR r.at >= :since OR l.at >= :since`,
    apply: (row, tx) => {
      const id = String(row.session_id)
      tx.put('chat', id, { ...pick(row, CHAT), host: 'orca', host_ref: id })
      tx.setLinks(
        `pulse:sessions:${id}`,
        row.via === 'launch' && typeof row.parent_id === 'string'
          ? [
              {
                from: { type: 'chat', id: row.parent_id },
                rel: 'launched',
                to: { type: 'chat', id },
                at: Number(row.linked_at)
              }
            ]
          : []
      )
    }
  },
  {
    name: 'waitings',
    from: 'waitings t',
    columns: `t.id, t.direction, t.person_id, t.agent_session_id AS chat_id, t.title, t.detail, t.expects,
      COALESCE(t.source_ref, t.source) AS source_url, t.status, t.due_at, t.next_action, t.resolution,
      t.created_at, t.resolved_at`,
    where: `COALESCE(t.source_ref, '') || ' ' || t.source NOT LIKE '%gmail%'
      AND COALESCE(t.source_ref, '') || ' ' || t.source NOT LIKE '%mail.google%'
      AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = t.conversation_id AND c.key LIKE 'gmail%')`,
    changedSince: `t.status = 'open' OR t.created_at >= :since OR t.resolved_at >= :since`,
    apply: (row, tx) => tx.put('wait', String(row.id), pick(row, WAIT))
  },
  {
    name: 'conversation_messages',
    from: 'conversation_messages t JOIN conversations c ON c.id = t.conversation_id',
    columns: `c.key, t.ts, t.direction, t.author_id, t.text, t.link, t.at, t.session_id`,
    // Why not 'approve': that line is written at the yes, before the send; the receipt replaces it.
    where: `c.key ${NOT_MAIL} AND t.reader <> 'approve'`,
    changedSince: 't.at >= :since OR c.last_at >= :since',
    apply: (row, tx) => {
      const key = String(row.key)
      const author = value(row, 'author_id')
      const person = tx.all(
        'SELECT id FROM person WHERE slack_user_id = ? OR clickup_user_id = ?',
        author,
        author
      )[0]
      tx.put('message', `${key}#${row.ts}`, {
        direction: value(row, 'direction'),
        channel: key.slice(0, key.indexOf(':')),
        conversation_key: key,
        thread_ref: key.split(':').slice(2).join(':') || null,
        author_ref: author,
        person_id: person ? String(person.id) : null,
        chat_id: value(row, 'session_id'),
        body: value(row, 'text'),
        url: value(row, 'link'),
        external_id: value(row, 'ts'),
        status: row.direction === 'out' ? 'sent' : 'received',
        at: value(row, 'at')
      })
    }
  },
  {
    name: 'drafts',
    from: 'drafts t',
    // Why no text for 'other': those cards hold shell commands, which may carry a key.
    columns: `t.id, t.kind, t.person_id, t.status, t.created_at,
      json_extract(t.payload, '$.service') AS service, json_extract(t.payload, '$.toolName') AS tool_name,
      json_extract(t.payload, '$.agentSessionId') AS chat_id,
      CASE WHEN ${COPIED} THEN t.target END AS target,
      CASE WHEN ${COPIED} AND t.kind <> 'other' THEN t.body END AS body`,
    changedSince: 't.updated_at >= :since',
    apply: (row, tx) =>
      tx.put('approval', String(row.id), {
        kind: 'send',
        channel: value(row, 'service'),
        operation: value(row, 'kind'),
        ...pick(row, [
          'chat_id',
          'person_id',
          'target',
          'tool_name',
          'status',
          'created_at',
          'body'
        ])
      })
  },
  {
    name: 'decisions',
    from: 'decisions t',
    columns: `t.id, t.kind, t.draft_id, t.title, t.body, t.outcome, t.person_id, t.source, t.decided_at`,
    changedSince: 't.decided_at >= :since',
    apply: (row, tx) => {
      const decided = { decided_by: value(row, 'source'), decided_at: value(row, 'decided_at') }
      if (row.kind === 'decision') {
        const body = [row.title, row.body].filter(Boolean).join('\n')
        tx.put('approval', String(row.id), {
          ...decided,
          kind: 'decision',
          status: 'approved',
          body,
          person_id: value(row, 'person_id'),
          created_at: value(row, 'decided_at')
        })
      } else if (typeof row.draft_id === 'string') {
        tx.put('approval', row.draft_id, { ...decided, decided_via: value(row, 'outcome') })
      }
    }
  }
]
