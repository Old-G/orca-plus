// Custom build (headquarters): one snapshot, no dispatcher calls, no reads from project files.
import {
  needsReview,
  type HeadquartersCard,
  type HeadquartersSnapshot
} from '../../../shared/hq-headquarters'
import type { PulseCore } from './pulse-core'
import { integer, optionalText, text } from './pulse-row-fields'
import { currentReview } from './pulse-work-review'
import { getSession } from './pulse-sessions'
import { hqSessionClosed } from '../../../shared/hq-sessions'
import { successorsOf } from './pulse-chat-chain'

export function headquarters(core: PulseCore, room: string | null): HeadquartersSnapshot {
  const db = core.db
  const cards = new Map<string, HeadquartersCard>()
  const bySession = new Map<string, HeadquartersCard | null>()
  const index = (card: HeadquartersCard) => {
    cards.set(card.workId, card)
    for (const id of new Set([...card.members, ...(card.lead ? [card.lead] : [])])) {
      bySession.set(id, bySession.has(id) ? null : card)
    }
  }
  function locate(card: HeadquartersCard) {
    let id = card.lead
    const visited = new Set<string>()
    while (id) {
      const session = getSession(core, id)
      if (!session || session.workspace !== card.room || visited.has(id) || visited.size >= 32) {
        card.review = true
        card.lead = null
        return
      }
      visited.add(id)
      const next = successorsOf(core, id)
      if (next.length > 1) {
        card.review = true
        card.lead = null
        return
      }
      if (next.length === 1) {
        id = next[0]
        continue
      }
      card.lead = id
      card.address = session.address
      card.worktreeId = session.worktreeId
      card.project = session.project ?? card.project
      card.closed = hqSessionClosed(session)
      card.at = Math.max(card.at, session.lastActivityAt)
      break
    }
  }
  const plans = db
    .prepare(`SELECT w.*,p.updated_at FROM hq_work w JOIN works p ON w.plan_key=p.key
    WHERE p.gone_at IS NULL AND (? IS NULL OR room=?) ORDER BY p.updated_at DESC`)
    .all(room, room)
  for (const row of plans) {
    const card: HeadquartersCard = {
      ...JSON.parse(text(row, 'checkpoint')),
      workId: text(row, 'work_id'),
      revision: integer(row, 'revision'),
      plan: text(row, 'plan_key'),
      room: optionalText(row, 'room'),
      lead: optionalText(row, 'lead'),
      project: null,
      closed: false,
      worktreeId: null,
      address: null,
      review: false,
      at: integer(row, 'updated_at'),
      questions: [],
      decisions: []
    }
    locate(card)
    if (!card.lead && card.state !== 'done') {
      card.review = true
    }
    index(card)
  }
  function standalone(
    workId: string,
    lead: string | null,
    scope: string | null,
    title: string,
    project: string | null,
    at: number,
    review: boolean
  ) {
    const card: HeadquartersCard = {
      workId,
      room: scope,
      lead,
      project,
      title,
      at,
      review,
      revision: 0,
      plan: null,
      goal: '',
      origin: 'Pulse',
      state: 'going',
      finished: 0,
      total: 0,
      next: '',
      decision: '',
      members: lead ? [lead] : [],
      worktreeId: null,
      address: null,
      closed: false,
      questions: [],
      decisions: []
    }
    locate(card)
    index(card)
    return card
  }
  const questions = db
    .prepare(`SELECT w.id,w.title,w.project,w.source,w.source_ref,w.status,w.reply,w.reply_delivered_at,
      w.replied_at,w.created_at,c.key,q.work_id,q.ambiguous,
      CASE WHEN q.question IS NULL THEN s.workspace ELSE q.room END AS scope,
      CASE WHEN q.question IS NULL THEN w.agent_session_id ELSE q.asker END AS asker
    FROM waitings w LEFT JOIN hq_questions q ON q.question=w.id
    LEFT JOIN sessions s ON s.session_id=w.agent_session_id LEFT JOIN conversations c ON c.id=w.conversation_id
    WHERE w.direction='on-them' AND (w.status='open' OR q.question IS NOT NULL)
    AND (? IS NULL OR scope=?) ORDER BY COALESCE(w.replied_at,w.created_at) DESC`)
    .all(room, room)
  const answers = db.prepare(
    'SELECT rowid,message,at,preview FROM hq_answers WHERE question=? ORDER BY rowid'
  )
  for (const row of questions) {
    const question = text(row, 'id')
    const scope = optionalText(row, 'scope')
    const asker = optionalText(row, 'asker')
    const bound = optionalText(row, 'work_id')
    const active = asker ? bySession.get(asker) : undefined
    const ambiguous = !!row.ambiguous || active === null
    const mail = [row.key, row.source_ref, row.source].some((s) =>
      String(s).toLowerCase().includes('gmail')
    )
    const title = mail ? 'Mail thread' : text(row, 'title').slice(0, 240)
    const id = bound ?? (asker && !ambiguous ? `chat:${asker}` : `question:${question}`)
    let card = cards.get(id)
    if (!card && (!bound || bound.startsWith('chat:')) && !ambiguous && active?.room === scope) {
      card = active
    }
    if (!card && row.status !== 'open') {
      continue
    }
    if (!card) {
      const detached = ambiguous || (!!bound && !bound.startsWith('chat:'))
      card = standalone(
        id,
        detached ? null : asker,
        scope,
        title,
        optionalText(row, 'project'),
        integer(row, 'created_at'),
        detached || !asker
      )
    }
    if (card.room !== scope) {
      continue
    }
    const seen = new Set<string>()
    const history = mail
      ? []
      : answers.all(question).map((answer) => {
          const message = text(answer, 'message')
          const correction = seen.has(message)
          seen.add(message)
          return {
            id: String(answer.rowid),
            at: integer(answer, 'at'),
            text: text(answer, 'preview'),
            correction
          }
        })
    if (!mail && !history.length && typeof row.reply === 'string') {
      history.push({
        id: 'legacy',
        at: Number(row.replied_at ?? row.created_at),
        text: row.reply.slice(0, 560),
        correction: false
      })
    }
    const open = row.status === 'open'
    card.questions.push({
      id: question,
      title,
      source: mail ? 'Gmail' : text(row, 'source'),
      open,
      pending: open && !!row.reply && row.reply_delivered_at == null,
      answers: history
    })
    card.at = Math.max(card.at, history.at(-1)?.at ?? 0, integer(row, 'created_at'))
  }
  const owner = db
    .prepare(`SELECT id,title,source,session_id,workspace,project,at FROM journal
    WHERE needs >= 'owner:' AND needs < 'owner;' AND status='open' AND (? IS NULL OR workspace=?)
    ORDER BY at DESC`)
    .all(room, room)
  for (const row of owner) {
    const id = text(row, 'id')
    const session = optionalText(row, 'session_id')
    const scope = text(row, 'workspace')
    const known = session ? bySession.get(session) : null
    const title = text(row, 'title')
    const card =
      known && known.room === scope
        ? known
        : standalone(
            `decision:${id}`,
            known === null ? null : session,
            scope,
            title,
            optionalText(row, 'project'),
            integer(row, 'at'),
            known === null && !!session
          )
    card.decisions.push({ id, title, source: text(row, 'source') })
    card.at = Math.max(card.at, integer(row, 'at'))
  }
  for (const card of cards.values()) {
    if (card.lead && bySession.get(card.lead) === null) {
      card.lead = null
      card.worktreeId = null
      card.address = null
      card.review = true
    }
    card.result = currentReview(core, card)
    card.at = Math.max(card.at, card.result?.at ?? 0)
    card.members = card.members.filter(
      (id) => bySession.get(id) === card && getSession(core, id)?.workspace === card.room
    )
  }
  return {
    room,
    cards: [...cards.values()].sort(
      (a, b) => Number(needsReview(b)) - Number(needsReview(a)) || b.at - a.at
    )
  }
}
