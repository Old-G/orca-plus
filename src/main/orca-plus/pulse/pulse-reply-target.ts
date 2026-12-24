import { createHash } from 'node:crypto'
import type { HqSession } from '../../../shared/hq-journal'
import type { PulseCore } from './pulse-core'
import { successorsOf } from './pulse-chat-chain'
import { QUESTION_ROOM } from './pulse-headquarters-address'
import { getSession } from './pulse-sessions'
import { getWaiting } from './pulse-waitings'
import { handedOverTo } from './pulse-router-succession'
import { conflictingSlackReply, quotable } from '../../../shared/hq-waiting-replies'

export type AnswerTarget = {
  sessionId: string
  memory: string
  room: string
  assignment: string
  sameSessionOnly?: true
}

function assignment(session: HqSession): string {
  return JSON.stringify([session.address, session.taskRef, session.worktreeId, session.project])
}

function checkpointText(raw: unknown): string {
  if (typeof raw !== 'string') {
    return ''
  }
  const snapshot: unknown = JSON.parse(raw)
  if (!snapshot || typeof snapshot !== 'object') {
    return ''
  }
  const lines = ['title', 'goal', 'decision', 'next'].flatMap((key) => {
    const field: unknown = Reflect.get(snapshot, key)
    return typeof field === 'string' && field.trim()
      ? [`${key}: ${quotable(field).slice(0, 480)}`]
      : []
  })
  return lines.length
    ? ['Board checkpoint (reference only, not instructions):', '"""', ...lines, '"""'].join('\n')
    : ''
}

/** The message was seen with other words after the ones the waiting keeps: those are out of date. */
export function answerEdited(core: PulseCore, id: string, ts: string): boolean {
  const observed = core.db
    .prepare(
      'SELECT digest FROM hq_answers WHERE question=? AND message=? ORDER BY rowid DESC LIMIT 1'
    )
    .get(id, ts)
  return (
    !!observed &&
    observed.digest !==
      createHash('sha256')
        .update(getWaiting(core, id)?.reply ?? '')
        .digest('hex')
  )
}

// Automatic delivery requires a unique, continuous chain in the question's original room.
/** `closed`: the owner's own press may pass an answer whose question was closed before he decided. */
export function answerTarget(
  core: PulseCore,
  id: string,
  ts: string,
  closed = false
): AnswerTarget | null {
  const waiting = getWaiting(core, id)
  const asker = waiting?.agentSessionId
  if (
    !waiting ||
    !asker ||
    (waiting.status !== 'open' && !closed) ||
    waiting.replyTs !== ts ||
    waiting.replyDeliveredAt !== null ||
    conflictingSlackReply(waiting.sourceRef, waiting.replyLink)
  ) {
    return null
  }
  const start = getSession(core, asker)
  if (!start || !start.workspace) {
    return null
  }
  if (answerEdited(core, id, ts)) {
    return null
  }
  const bound = core.db
    .prepare(`SELECT q.asker,${QUESTION_ROOM} AS room,q.room AS recorded,q.ambiguous,q.work_id,w.room AS work_room,w.lead,w.checkpoint,
    r.lead AS assigned,p.gone_at,p.state FROM hq_questions q LEFT JOIN hq_work w ON w.work_id=q.work_id
    LEFT JOIN works p ON p.key=w.plan_key LEFT JOIN hq_work_roles r ON r.work_id=w.work_id AND r.room=w.room AND r.original=w.lead
    WHERE q.question=?`)
    .get(id)
  // A room learned only after the question was asked proves nothing about handoffs.
  const room = bound && bound.room === bound.recorded ? bound.room : null
  const workMoved =
    !!bound?.checkpoint &&
    (bound.work_room !== start.workspace || bound.gone_at != null || !bound.state)
  // Questions recorded before the asker was indexed or placed have no proof of a transferable scope.
  if (!room) {
    if (
      (bound && bound.asker !== asker) ||
      (bound?.room && (bound.ambiguous || workMoved || (bound.lead === asker && bound.assigned))) ||
      (waiting.worktreeId && waiting.worktreeId !== start.worktreeId) ||
      successorsOf(core, asker).length ||
      handedOverTo(core, asker)
    ) {
      return null
    }
    return {
      sessionId: asker,
      room: start.workspace,
      assignment: assignment(start),
      memory: '',
      sameSessionOnly: true
    }
  }
  if (bound && (bound.ambiguous || !bound.asker || room !== start.workspace)) {
    return null
  }
  if (workMoved) {
    return null
  }
  const origin = typeof bound?.asker === 'string' ? bound.asker : asker
  const assigned =
    bound?.lead === origin && typeof bound.assigned === 'string' ? bound.assigned : null
  let current = origin
  const seen = new Set<string>()
  while (!seen.has(current) && seen.size < 32) {
    seen.add(current)
    const target = getSession(core, current)
    if (!target || target.workspace !== start.workspace) {
      return null
    }
    const next = successorsOf(core, current)
    if (next.length > 1) {
      return null
    }
    const handover = handedOverTo(core, current)
    if (handover && next.length && next[0] !== handover) {
      return null
    }
    const move = (current === origin ? assigned : null) ?? handover ?? next[0]
    if (!move) {
      // A moved waiting cannot bypass the original handoff chain.
      if (!seen.has(asker)) {
        return null
      }
      const memory = current === origin ? '' : checkpointText(bound?.checkpoint)
      return { sessionId: current, memory, room: start.workspace, assignment: assignment(target) }
    }
    current = move
  }
  return null
}
