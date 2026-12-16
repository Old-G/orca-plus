// Custom build (headquarters): durable addresses are independent of the rebuildable works table.
import { randomUUID, createHash } from 'node:crypto'
import type { PulseWaiting, PulseWaitingReply } from '../../../shared/pulse-types'
import type { HqWorkPlan, PulseWorkCard } from '../../../shared/hq-work-plan'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { successorsOf } from './pulse-chat-chain'
import type { PulseCore } from './pulse-core'
import { optionalText, text } from './pulse-row-fields'

export const HEADQUARTERS_SCHEMA = `
CREATE TABLE IF NOT EXISTS hq_work (
  work_id TEXT PRIMARY KEY, plan_key TEXT UNIQUE NOT NULL, file_id TEXT,
  lead TEXT, room TEXT, checkpoint TEXT NOT NULL, revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hq_progress (
  work_id TEXT NOT NULL, room TEXT NOT NULL, revision INTEGER NOT NULL,
  finished INTEGER NOT NULL, total INTEGER NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(work_id,room,revision)
);
CREATE TABLE IF NOT EXISTS hq_members (
  work_id TEXT NOT NULL REFERENCES hq_work(work_id), session TEXT NOT NULL,
  PRIMARY KEY(session, work_id)
);
CREATE TABLE IF NOT EXISTS hq_questions (
  question TEXT PRIMARY KEY REFERENCES waitings(id) ON DELETE CASCADE,
  work_id TEXT NOT NULL, asker TEXT, room TEXT, ambiguous INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hq_answers (
  question TEXT NOT NULL REFERENCES hq_questions(question) ON DELETE CASCADE,
  message TEXT NOT NULL, digest TEXT NOT NULL, at INTEGER NOT NULL, preview TEXT NOT NULL,
  PRIMARY KEY(question, message, digest)
);
`

function planLead(core: PulseCore, plan: HqWorkPlan): string | null {
  const ref = plan.leadSessionRef
  if (ref && ref.length > 8) {
    return ref
  }
  if (!ref && !plan.leadAddress) {
    return null
  }
  const rows = ref
    ? core.db
        .prepare('SELECT session_id FROM sessions WHERE session_id GLOB ? LIMIT 2')
        .all(`${ref}*`)
    : core.db
        .prepare('SELECT session_id,workspace FROM sessions WHERE address = ? LIMIT 65')
        .all(plan.leadAddress)
  if (rows.length === 1) {
    return text(rows[0], 'session_id')
  }
  if (
    ref ||
    !rows.length ||
    rows.length > 64 ||
    new Set(rows.map((row) => row.workspace)).size !== 1
  ) {
    return null
  }
  const ids = new Set(rows.map((row) => text(row, 'session_id')))
  const endpoints = new Set<string>()
  for (const start of ids) {
    let cursor = start
    const seen = new Set<string>()
    while (!seen.has(cursor)) {
      seen.add(cursor)
      const next = successorsOf(core, cursor)
      if (!next.length) {
        endpoints.add(cursor)
        break
      }
      if (next.length !== 1 || !ids.has(next[0]) || seen.has(next[0])) {
        return null
      }
      cursor = next[0]
    }
  }
  return endpoints.size === 1 ? [...endpoints][0] : null
}

export function checkpointPlan(
  core: PulseCore,
  plan: HqWorkPlan,
  card: PulseWorkCard,
  fileId: string | null,
  keys: ReadonlySet<string>,
  planText: string
): void {
  const db = core.db
  const lead = planLead(core, plan)
  const sessions = db.prepare('SELECT workspace FROM sessions WHERE session_id = ?')
  const room = lead ? (sessions.get(lead)?.workspace ?? null) : null
  const previous = db.prepare('SELECT * FROM hq_work WHERE plan_key = ?').get(plan.key)
  // Preserve an on-disk rename only with a unique file identity, never a similar title or agent.
  const same =
    !previous && fileId
      ? db.prepare('SELECT * FROM hq_work WHERE file_id = ? LIMIT 2').all(fileId)
      : []
  const prior =
    previous ?? (same.length === 1 && !keys.has(text(same[0], 'plan_key')) ? same[0] : undefined)
  const id = prior ? text(prior, 'work_id') : randomUUID()
  const memberIds = card.chats.filter(
    (session) => room && sessions.get(session)?.workspace === room
  )
  const next = plan.rows.find((_, i) => !card.rows[i].done)
  const finished = card.rows.filter((r) => r.done).length
  const total = card.rows.length
  const checkpoint = JSON.stringify({
    planDigest: createHash('sha256').update(planText).digest('hex'),
    title: card.title.slice(0, 240),
    goal: card.goal.text.slice(0, 480),
    origin: card.goal.source,
    state:
      card.state === 'done' && !plan.closed && (!total || finished !== total)
        ? 'dormant'
        : card.state,
    total,
    finished,
    next: next ? [next.id, next.task, next.status].filter(Boolean).join(' · ').slice(0, 360) : '',
    decision: card.decided.at(-1)?.slice(0, 320) ?? '',
    members: memberIds
  })
  if (
    prior &&
    prior.plan_key === plan.key &&
    prior.file_id === fileId &&
    prior.lead === lead &&
    prior.room === room &&
    prior.checkpoint === checkpoint
  ) {
    return
  }
  db.prepare(`INSERT INTO hq_work(work_id,plan_key,file_id,lead,room,checkpoint,revision)
    VALUES (?,?,?,?,?,?,1) ON CONFLICT(work_id) DO UPDATE SET
    plan_key=excluded.plan_key,file_id=excluded.file_id,lead=excluded.lead,room=excluded.room,
    checkpoint=excluded.checkpoint,revision=revision+1`).run(
    id,
    plan.key,
    fileId,
    lead,
    room,
    checkpoint
  )
  if (room) {
    const old = db
      .prepare(
        'SELECT finished,total FROM hq_progress WHERE work_id=? AND room=? ORDER BY revision DESC LIMIT 1'
      )
      .get(id, room)
    if (old?.finished !== finished || old.total !== total) {
      db.prepare(
        'INSERT INTO hq_progress(work_id,room,revision,finished,total,at) SELECT work_id,room,revision,?,?,? FROM hq_work WHERE work_id=?'
      ).run(finished, total, core.clock.now(), id)
    }
  }
  if (prior && (prior.lead !== lead || prior.room !== room)) {
    db.prepare('DELETE FROM hq_work_roles WHERE work_id=?').run(id)
  }
  db.prepare('DELETE FROM hq_members WHERE work_id=?').run(id)
  const insert = db.prepare('INSERT INTO hq_members(work_id,session) VALUES(?,?)')
  for (const member of memberIds) {
    insert.run(id, member)
  }
  db.prepare(
    'DELETE FROM hq_work_roles WHERE work_id=? AND lead NOT IN (SELECT session FROM hq_members WHERE work_id=?)'
  ).run(id, id)
}

export function bindQuestion(core: PulseCore, waiting: PulseWaiting): void {
  if (waiting.direction !== 'on-them') {
    return
  }
  const asker = waiting.agentSessionId
  const room = asker
    ? (core.db.prepare('SELECT workspace FROM sessions WHERE session_id=?').get(asker)?.workspace ??
      null)
    : null
  const matches = core.db
    .prepare(`SELECT m.work_id FROM hq_members m JOIN hq_work w USING(work_id)
    JOIN works p ON w.plan_key=p.key WHERE m.session=? AND w.room=? AND p.gone_at IS NULL LIMIT 2`)
    .all(asker, room)
  const workId =
    matches.length === 1
      ? text(matches[0], 'work_id')
      : asker && room && !matches.length
        ? `chat:${asker}`
        : `question:${waiting.id}`
  core.db
    .prepare(
      `INSERT OR IGNORE INTO hq_questions(question,work_id,asker,room,ambiguous) VALUES(?,?,?,?,?)`
    )
    .run(waiting.id, workId, asker, room, Number(matches.length > 1 || !room))
}

// Shadow history never claims or delivers an answer. The reader can replay an edited message.
export function observeAnswer(
  core: PulseCore,
  waiting: PulseWaiting,
  reply: PulseWaitingReply
): void {
  if (waiting.direction !== 'on-them') {
    return
  }
  const db = core.db
  const source = db
    .prepare(`SELECT c.key, w.source_ref FROM waitings w LEFT JOIN conversations c
    ON c.id=w.conversation_id WHERE w.id=?`)
    .get(waiting.id)
  if (
    !source ||
    [optionalText(source, 'key'), optionalText(source, 'source_ref'), waiting.source].some((s) =>
      /gmail|mail\.google\./i.test(s ?? '')
    )
  ) {
    return
  }
  const insert = db.prepare(
    'INSERT OR IGNORE INTO hq_answers(question,message,digest,at,preview) VALUES(?,?,?,?,?)'
  )
  function append(message: string, body: string, at: number) {
    insert.run(
      waiting.id,
      message,
      createHash('sha256').update(body).digest('hex'),
      at,
      body.slice(0, 560)
    )
  }
  if (!db.prepare('SELECT 1 FROM hq_questions WHERE question=?').get(waiting.id)) {
    bindQuestion(core, waiting)
    if (waiting.replyTs && waiting.reply) {
      append(waiting.replyTs, waiting.reply, waiting.repliedAt ?? waiting.createdAt)
    }
    if (waiting.replyNext) {
      append(waiting.replyNext.ts, waiting.replyNext.text, core.clock.now())
    }
  }
  append(reply.ts, reply.text, core.clock.now())
}

export function heldReply(json: string | null): PulseWaitingReply | null {
  if (!json) {
    return null
  }
  try {
    const value = JSON.parse(json) as Partial<PulseWaitingReply> | null
    return value && typeof value.text === 'string' && typeof value.ts === 'string'
      ? (value as PulseWaitingReply)
      : null
  } catch {
    return null
  }
}

export function readAnswerHistory(core: PulseCore, row: SqliteRow, mail: boolean) {
  const messages = mail
    ? []
    : core.db
        .prepare('SELECT rowid,message,at,preview FROM hq_answers WHERE question=? ORDER BY rowid')
        .all(text(row, 'id'))
  const seen = new Set<string>()
  const history = messages.map((answer) => {
    const message = text(answer, 'message')
    const correction = seen.has(message)
    seen.add(message)
    return {
      id: String(answer.rowid),
      at: Number(answer.at),
      text: text(answer, 'preview'),
      correction
    }
  })
  if (!mail && !messages.length && typeof row.reply === 'string') {
    history.push({
      id: 'legacy',
      at: Number(row.replied_at ?? row.created_at),
      text: row.reply.slice(0, 560),
      correction: false
    })
  }
  if (!mail && !messages.length) {
    const held = heldReply(optionalText(row, 'reply_next'))
    if (held) {
      history.push({
        id: 'legacy-next',
        at: Number(row.replied_at ?? row.created_at),
        text: held.text.slice(0, 560),
        correction: false
      })
    }
  }
  const candidate = messages.filter((m) => m.message === row.reply_ts)
  // Pulse passes its current reply only. An edited or clipped body needs an explicit review in Feed.
  const pendingId =
    candidate.length === 1 && candidate[0].preview === row.reply
      ? String(candidate[0].rowid)
      : !messages.length && history[0]?.text === row.reply
        ? 'legacy'
        : undefined
  const pendingTs = pendingId ? (optionalText(row, 'reply_ts') ?? undefined) : undefined
  return { history, pendingId, pendingTs }
}
