// Custom build (headquarters): one snapshot, no dispatcher calls, no reads from project files.
import {
  byAttention,
  type HeadquartersCard,
  type HeadquartersSnapshot
} from '../../../shared/hq-headquarters'
import { HQ_WAITING_REPLY_KIND } from '../../../shared/hq-waiting-reply-bell'
import { OUTGOING_APPROVAL_BELL_KIND } from '../../../shared/outgoing-approval/outgoing-approval-bell'
import type { PulseCore } from './pulse-core'
import { integer, optionalInteger, optionalText, text } from './pulse-row-fields'
import { readAnswerHistory } from './pulse-answer-history'
import { workSources } from './pulse-intake'
import { currentReview } from './pulse-work-review'
import { getSession } from './pulse-sessions'
import { hqSessionClosed } from '../../../shared/hq-sessions'
import { successorsOf } from './pulse-chat-chain'
import { questionSource } from './pulse-clickup-checks'
import { QUESTION_ROOM } from './pulse-headquarters-address'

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
    .prepare(`SELECT w.*,p.updated_at,r.lead AS assigned FROM hq_work w JOIN works p ON w.plan_key=p.key
    LEFT JOIN hq_work_roles r ON w.work_id=r.work_id AND w.room=r.room AND w.lead=r.original
      AND EXISTS(SELECT 1 FROM hq_members m WHERE m.work_id=w.work_id AND m.session=r.lead)
    WHERE p.gone_at IS NULL AND (? IS NULL OR w.room=?) ORDER BY p.updated_at DESC`)
    .all(room, room)
  for (const row of plans) {
    const card: HeadquartersCard = {
      ...JSON.parse(text(row, 'checkpoint')),
      workId: text(row, 'work_id'),
      revision: integer(row, 'revision'),
      plan: text(row, 'plan_key'),
      room: optionalText(row, 'room'),
      lead: optionalText(row, 'assigned') ?? optionalText(row, 'lead'),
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
    if (!card.lead && card.state !== 'done' && card.state !== 'dormant') {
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
  // Why +inbox.kind: it keeps SQLite on the open cards' index, not on every card of the kind ever.
  const questions = db
    .prepare(`SELECT w.id,w.title,w.project,w.source,w.source_ref,w.reply_link,w.status,w.reply,w.reply_ts,w.reply_delivered_at,w.agent_session_id,w.reply_next,
      w.replied_at,w.created_at,c.key,q.work_id,q.ambiguous,p.clickup_user_id,p.name AS waiting_on,
      k.checked_at,k.attempted_at,k.failure,k.read_scope,
      (SELECT MAX(m.at) FROM conversation_messages m WHERE m.conversation_id=w.conversation_id
       AND m.direction='in' AND m.at>=COALESCE(CASE WHEN w.sent_ts IS NOT NULL THEN w.sent_at END,w.created_at)) AS observed_at,
      EXISTS(SELECT 1 FROM inbox WHERE inbox.done_at IS NULL AND +inbox.kind='${HQ_WAITING_REPLY_KIND}'
        AND inbox.dedupe_key LIKE '${HQ_WAITING_REPLY_KIND}:' || w.id || ':%') AS live,
      CASE WHEN q.question IS NULL THEN s.workspace ELSE ${QUESTION_ROOM} END AS scope,
      CASE WHEN q.question IS NULL THEN w.agent_session_id ELSE q.asker END AS asker
    FROM waitings w LEFT JOIN hq_questions q ON q.question=w.id
    LEFT JOIN people p ON p.id=w.person_id LEFT JOIN hq_clickup_checks k ON k.question=w.id
    LEFT JOIN sessions s ON s.session_id=w.agent_session_id LEFT JOIN conversations c ON c.id=w.conversation_id
    WHERE w.direction='on-them' AND (w.status='open' OR q.question IS NOT NULL)
    AND (? IS NULL OR scope=?) ORDER BY COALESCE(w.replied_at,w.created_at) DESC`)
    .all(room, room)
  for (const row of questions) {
    const question = text(row, 'id')
    const scope = optionalText(row, 'scope')
    const asker = optionalText(row, 'asker')
    const bound = optionalText(row, 'work_id')
    const active = asker ? bySession.get(asker) : undefined
    const ambiguous = !!row.ambiguous || active === null
    const mail = [row.key, row.source_ref, row.source].some((s) =>
      /gmail|mail\.google\./i.test(String(s))
    )
    const title = mail ? 'Mail thread' : text(row, 'title').slice(0, 240)
    let id = bound ?? (asker && !ambiguous ? `chat:${asker}` : `question:${question}`)
    let card = cards.get(id)
    if (!card && (!bound || bound.startsWith('chat:')) && !ambiguous && active?.room === scope) {
      card = active
    }
    // A card of another room never takes the question, but an open one still needs a place.
    const elsewhere = !!card && card.room !== scope
    if (elsewhere) {
      card = undefined
      id = `question:${question}`
    }
    if (!card && row.status !== 'open') {
      continue
    }
    if (!card) {
      const detached = elsewhere || ambiguous || (!!bound && !bound.startsWith('chat:'))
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
    const { history, pendingTs, pendingId } = readAnswerHistory(core, row, mail)
    const currentAsker = optionalText(row, 'agent_session_id')
    const open = row.status === 'open'
    const observedAt = optionalInteger(row, 'observed_at')
    card.at = Math.max(card.at, observedAt ?? 0)
    card.questions.push({
      id: question,
      waitingOn:
        !mail && open && scope ? (optionalText(row, 'waiting_on') ?? undefined) : undefined,
      pendingTs,
      pendingId,
      asker:
        currentAsker &&
        !card.review &&
        bySession.get(currentAsker) === card &&
        getSession(core, currentAsker)?.workspace === scope &&
        (currentAsker === asker || currentAsker === card.lead)
          ? currentAsker
          : undefined,
      title,
      ...questionSource(row, mail, open),
      observedAt,
      open,
      pending: open && !!row.reply && row.reply_delivered_at == null,
      ...(row.live ? { live: true } : {}),
      answers: history
    })
    card.at = Math.max(card.at, history.at(-1)?.at ?? 0, integer(row, 'created_at'))
  }
  // Why job: a background job has no chat to keep its question open; the open entry itself is live.
  const owner = db
    .prepare(`SELECT id,title,source,session_id,workspace,project,at,
      journal.ref_kind='job' OR EXISTS(SELECT 1 FROM inbox WHERE inbox.done_at IS NULL AND (
        (journal.ref_kind='draft' AND inbox.kind='${OUTGOING_APPROVAL_BELL_KIND}'
          AND inbox.ref_id=journal.ref_id) OR
        (journal.ref_kind IN ('waiting','waiting-reply') AND inbox.kind='${HQ_WAITING_REPLY_KIND}'
          AND inbox.dedupe_key LIKE '${HQ_WAITING_REPLY_KIND}:' || journal.ref_id || ':%')
      )) AS live FROM journal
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
    card.decisions.push({
      id,
      title,
      source: text(row, 'source'),
      ...(row.live ? { live: true } : {})
    })
    card.at = Math.max(card.at, integer(row, 'at'))
  }
  for (const card of cards.values()) {
    if (card.lead && bySession.get(card.lead) === null) {
      card.lead = null
      card.worktreeId = null
      card.address = null
      card.review = true
    }
    if (card.plan) {
      const measures = db
        .prepare(
          'SELECT finished,total,at FROM hq_progress WHERE work_id=? AND room=? ORDER BY revision DESC LIMIT 2'
        )
        .all(card.workId, card.room)
      if (measures[0]) {
        card.measuredAt = integer(measures[0], 'at')
      }
      const previous = measures[1]
      if (previous) {
        card.previous = {
          finished: integer(previous, 'finished'),
          total: integer(previous, 'total'),
          at: integer(previous, 'at')
        }
      }
      card.sources = workSources(core, card.workId, card.room)
      for (const source of card.sources) {
        card.at = Math.max(card.at, source.last ?? 0)
      }
    }
    const members = card.members.flatMap((id) => {
      const session = bySession.get(id) === card ? getSession(core, id) : null
      return session && session.workspace === card.room ? [session] : []
    })
    card.members = members.map((s) => s.sessionId)
    const related = members.flatMap((s) =>
      s.worktreeId && s.sessionId !== card.lead
        ? [
            {
              sessionId: s.sessionId,
              worktreeId: s.worktreeId,
              label:
                s.address ||
                [s.project, s.agent, s.sessionId.slice(0, 8)].filter(Boolean).join(' · ')
            }
          ]
        : []
    )
    if (related.length) {
      card.related = related
    }
    card.result = currentReview(core, card)
    card.at = Math.max(card.at, card.result?.at ?? 0)
  }
  return {
    room,
    cards: [...cards.values()].sort(byAttention)
  }
}
