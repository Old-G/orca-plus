import { holdWaiting, incomingManual, waitingKeys } from '../../hq-today/hq-incoming-hold'
import { incomingOrigin, originKey } from '../../hq-today/hq-incoming-origin'
import { pinIncoming, recordOrigin } from './pulse-incoming-index'
// Custom build (pulse): waitings — "Ann waits for my answer" (on-me) and "I wait for Ann" (on-them).
/* eslint-disable max-lines -- Why: one module for every waiting operation, one function each; split when it next grows */
import type { SqliteBindings, SqliteRow } from '../../sqlite/sqlite-statement'
import type { HqLedgerSignal } from '../../../shared/hq-ledger'
import type {
  PulseWaiting,
  PulseWaitingAdded,
  PulseWaitingFilter,
  PulseWaitingInput,
  PulseWaitingPatch,
  PulseWaitingReply,
  PulseWaitingStatus
} from '../../../shared/pulse-types'
import {
  findDuplicateWaiting,
  waitingQuestionAddress
} from '../../../shared/pulse-waiting-similarity'
import {
  conflictingSlackReply,
  fitBodies,
  parseSlackMessageRef,
  parseSlackThreadRef
} from '../../../shared/hq-waiting-replies'
import type { PulseCore } from './pulse-core'
import { bindQuestion, observeAnswer, heldReply } from './pulse-headquarters-address'
import { getSession } from './pulse-sessions'
import { successorsOf } from './pulse-chat-chain'
import {
  HQ_SENT_READER,
  pairWaitingWithSend,
  recipientFits,
  sentPlaceRef,
  waitingSend
} from './pulse-outbox'
import { integer, oneOf, optionalInteger, optionalText, text } from './pulse-row-fields'
import { hqJoinedClickUpReceipt } from '../../../shared/hq-intake-external'
import { withHqWaitingAsked } from '../../../shared/hq-waiting-tags'

const DIRECTIONS = ['on-me', 'on-them'] as const
const STATUSES = ['open', 'resolved', 'cancelled'] as const

function toWaiting(row: SqliteRow): PulseWaiting {
  return {
    id: text(row, 'id'),
    direction: oneOf(row, 'direction', DIRECTIONS),
    personId: optionalText(row, 'person_id'),
    project: optionalText(row, 'project'),
    title: text(row, 'title'),
    detail: optionalText(row, 'detail'),
    nextAction: optionalText(row, 'next_action'),
    source: text(row, 'source'),
    sourceRef: optionalText(row, 'source_ref'),
    ...(typeof row.question_link === 'string' ? { questionLink: row.question_link } : {}),
    status: oneOf(row, 'status', STATUSES),
    dueAt: optionalInteger(row, 'due_at'),
    resolution: optionalText(row, 'resolution'),
    createdAt: integer(row, 'created_at'),
    ...(typeof row.sent_ts === 'string'
      ? { sentMessageId: row.sent_ts, sentAt: optionalInteger(row, 'sent_at') }
      : {}),
    resolvedAt: optionalInteger(row, 'resolved_at'),
    agentSessionId: optionalText(row, 'agent_session_id'),
    wake: optionalInteger(row, 'wake') === 1,
    paneKey: optionalText(row, 'pane_key'),
    worktreeId: optionalText(row, 'worktree_id'),
    reply: optionalText(row, 'reply'),
    replyAuthor: optionalText(row, 'reply_author'),
    replyTs: optionalText(row, 'reply_ts'),
    repliedAt: optionalInteger(row, 'replied_at'),
    replyDeliveredAt: optionalInteger(row, 'reply_delivered_at'),
    replySkipped: optionalInteger(row, 'reply_skipped') === 1,
    replyDeliveredTo: optionalText(row, 'reply_delivered_to'),
    replyLink: optionalText(row, 'reply_link'),
    replyAuthorId: optionalText(row, 'reply_author_id'),
    replyParts: optionalText(row, 'reply_parts')?.split(',') ?? null,
    replyClaims: optionalText(row, 'reply_claims')?.split(',') ?? null,
    replyNext: heldReply(optionalText(row, 'reply_next'))
  }
}

const WAITING_SELECT = `SELECT *, (SELECT question_link FROM hq_clickup_checks
  WHERE question = waitings.id) AS question_link FROM waitings`

export function getWaiting(core: PulseCore, id: string): PulseWaiting | null {
  const row = core.db.prepare(`${WAITING_SELECT} WHERE id = ?`).get(id)
  return row ? toWaiting(row) : null
}

/** A delayed tool result may arrive after registration. Only an exact message or approval can backfill it. */
export function confirmWaitingSend(
  core: PulseCore,
  conversationId: string,
  send: HqLedgerSignal
): void {
  if (
    send.reader !== HQ_SENT_READER ||
    !send.fromOwner ||
    send.key.startsWith('gmail:') ||
    !send.sessionId
  ) {
    return
  }
  const open = core.db
    .prepare(
      `SELECT id, source, source_ref, decision_id, person_id FROM waitings
      WHERE direction='on-them' AND status='open' AND agent_session_id=? AND created_at>=?
        AND sent_ts IS NULL AND sent_at IS NULL AND (conversation_id IS NULL OR conversation_id=?)
        AND NOT EXISTS (SELECT 1 FROM waitings WHERE conversation_id=? AND sent_ts=?)`
    )
    .all(send.sessionId, send.at, conversationId, conversationId, send.ts)
  const matches = open.filter((row) => {
    const source = text(row, 'source')
    const ref = waitingQuestionAddress({ source, sourceRef: optionalText(row, 'source_ref') })
    if (
      (ref && ref.place !== send.key) ||
      (/^(?:slack|clickup|gitlab|gmail)$/.test(source) && !send.key.startsWith(`${source}:`)) ||
      !recipientFits(core, optionalText(row, 'person_id'), send.key)
    ) {
      return false
    }
    if (row.decision_id) {
      return (
        row.decision_id === send.decisionId &&
        (!ref?.message || ref.message === send.ts || ref.ref.startsWith('slack:'))
      )
    }
    return ref?.message === send.ts
  })
  if (matches.length !== 1) {
    return
  }
  const id = text(matches[0], 'id')
  core.db
    .prepare(
      `UPDATE waitings SET conversation_id=?, sent_at=?, sent_ts=?, sent_text=?,
       source_ref=COALESCE(source_ref, ?), decision_id=?,
       draft_id=(SELECT draft_id FROM decisions WHERE id=?) WHERE id=?`
    )
    .run(
      conversationId,
      send.at,
      send.ts,
      send.text,
      sentPlaceRef(send.key, send.ts, send.link),
      send.decisionId ?? null,
      send.decisionId ?? null,
      id
    )
  core.emit('waiting.updated', 'waiting', id, getWaiting(core, id))
}

export function addWaiting(core: PulseCore, input: PulseWaitingInput): PulseWaitingAdded {
  return core.transaction(() => {
    const createdAt = core.clock.now()
    const send = waitingSend(core, input, createdAt)
    const address = waitingQuestionAddress(input)
    const sessionId = input.agentSessionId ?? null
    const implicit = !address && input.direction === 'on-them' && !!sessionId
    const sourceRef = input.sourceRef?.trim() || (send && (address?.ref ?? send.ref))
    const outbound = send?.ts ? { sentMessageId: send.ts, sentAt: send.at } : {}
    // Only an unclaimed send distinguishes identical implicit registrations in the same chat.
    if (!input.allowDuplicate && !(implicit && send)) {
      if (implicit) {
        const prior = core.db
          .prepare(
            `${WAITING_SELECT} WHERE status='open' AND implicit_source=1
               AND agent_session_id=? AND source=? AND person_id IS ? AND project IS ?
               AND worktree_id IS ? AND title=?
             ORDER BY created_at DESC, rowid DESC LIMIT 1`
          )
          .get(
            sessionId,
            input.source,
            input.personId ?? null,
            input.project ?? null,
            input.worktreeId ?? null,
            input.title
          )
        if (prior) {
          return { ...toWaiting(prior), duplicate: true }
        }
      }
      const open = listWaitings(core, { status: 'open' })
      const duplicate = findDuplicateWaiting(open, { ...input, ...outbound, sourceRef })
      if (duplicate) {
        return { ...duplicate, duplicate: true }
      }
    }
    const waiting: PulseWaiting = {
      id: core.clock.newId(),
      direction: input.direction,
      personId: input.personId ?? null,
      project: input.project ?? null,
      title: input.title,
      detail: input.detail ?? null,
      nextAction: input.nextAction ?? null,
      source: input.source,
      sourceRef,
      status: 'open',
      dueAt: input.dueAt ?? null,
      resolution: null,
      createdAt,
      ...outbound,
      resolvedAt: null,
      agentSessionId: sessionId,
      wake: input.wake === true,
      paneKey: input.paneKey ?? null,
      worktreeId: input.worktreeId ?? null,
      reply: null,
      replyAuthor: null,
      replyTs: null,
      repliedAt: null,
      replyDeliveredAt: null
    }
    core.db
      .prepare(
        'INSERT INTO waitings (id, direction, person_id, project, title, detail, source, ' +
          'source_ref, status, due_at, created_at, agent_session_id, pane_key, worktree_id, next_action, wake, implicit_source) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        waiting.id,
        waiting.direction,
        waiting.personId,
        waiting.project,
        waiting.title,
        waiting.detail,
        waiting.source,
        waiting.sourceRef,
        waiting.status,
        waiting.dueAt,
        waiting.createdAt,
        waiting.agentSessionId,
        waiting.paneKey,
        waiting.worktreeId,
        waiting.nextAction ?? null,
        waiting.wake ? 1 : null,
        implicit && send ? 1 : null
      )
    // Custom build (hq-request-ledger): what was sent, where and what it waits for.
    pairWaitingWithSend(core, waiting, send)
    bindQuestion(core, waiting)
    core.emit('waiting.added', 'waiting', waiting.id, waiting)
    return waiting
  })
}

/** Custom build (hq-notes-dedup): the same note with a new date or detail updates, not repeats. */
export function updateWaiting(core: PulseCore, id: string, patch: PulseWaitingPatch): PulseWaiting {
  return core.transaction(() => {
    const existing = getWaiting(core, id)
    if (!existing) {
      throw new Error(`pulse: no waiting ${id}`)
    }
    if (existing.status !== 'open') {
      throw new Error(`pulse: waiting ${id} is already ${existing.status}`)
    }
    const updated: PulseWaiting = {
      ...existing,
      title: patch.title ?? existing.title,
      detail: patch.detail === undefined ? existing.detail : patch.detail,
      dueAt: patch.dueAt === undefined ? existing.dueAt : patch.dueAt,
      nextAction: patch.nextAction === undefined ? existing.nextAction : patch.nextAction
    }
    core.db
      .prepare(
        'UPDATE waitings SET title = ?, detail = ?, due_at = ?, next_action = ? WHERE id = ?'
      )
      .run(updated.title, updated.detail, updated.dueAt, updated.nextAction ?? null, id)
    core.emit('waiting.updated', 'waiting', id, updated)
    return updated
  })
}

/** Custom build (claude-handoff-launch): open waitings follow the chat that took over the work. */
export function moveOpenWaitingsToChat(
  core: PulseCore,
  fromSessionId: string,
  toSessionId: string
): PulseWaiting[] {
  return core.transaction(() => {
    if (!toSessionId || fromSessionId === toSessionId) {
      return []
    }
    const from = getSession(core, fromSessionId)
    const to = getSession(core, toSessionId)
    const next = successorsOf(core, fromSessionId)
    if (
      (from && to && from.workspace !== to.workspace) ||
      (to?.parentSessionId && to.parentSessionId !== fromSessionId) ||
      next.length > 1 ||
      (next.length === 1 && next[0] !== toSessionId)
    ) {
      return []
    }
    const moved = listWaitings(core, { status: 'open' }).filter(
      (waiting) => waiting.agentSessionId === fromSessionId
    )
    const update = core.db.prepare(
      'UPDATE waitings SET agent_session_id = ?, worktree_id = ?, pane_key = NULL WHERE id = ?'
    )
    return moved.map((waiting) => {
      // Keep the origin for scope and fork checks even for a question predating hq_questions.
      if (from) {
        bindQuestion(core, waiting)
      }
      const worktreeId = to?.worktreeId ?? waiting.worktreeId ?? null
      update.run(toSessionId, worktreeId, waiting.id)
      const updated: PulseWaiting = {
        ...waiting,
        agentSessionId: toSessionId,
        worktreeId,
        paneKey: null
      }
      core.emit('waiting.updated', 'waiting', waiting.id, updated)
      return updated
    })
  })
}

/** Closes an open waiting; closing one that is already closed is an error, not a no-op. */
export function closeWaiting(
  core: PulseCore,
  id: string,
  status: Exclude<PulseWaitingStatus, 'open'>,
  resolution?: string | null
): PulseWaiting {
  return core.transaction(() => {
    const existing = getWaiting(core, id)
    if (!existing) {
      throw new Error(`pulse: no waiting ${id}`)
    }
    if (existing.status !== 'open') {
      throw new Error(`pulse: waiting ${id} is already ${existing.status}`)
    }
    if (existing.replyDeliveredAt === null && holdWaiting(existing)) {
      throw new Error('Review the incoming answer before closing its question.')
    }
    const closed: PulseWaiting = {
      ...existing,
      status,
      resolution: resolution ?? null,
      resolvedAt: core.clock.now()
    }
    core.db
      .prepare('UPDATE waitings SET status = ?, resolution = ?, resolved_at = ? WHERE id = ?')
      .run(closed.status, closed.resolution, closed.resolvedAt, id)
    // Custom build (hq-ledger-feed): a conversation that waited on the owner only for this answer is
    // handled once the waiting closes; its next message from the person raises it again (Codex, 30.10).
    // Custom build (hq-ledger-answers-stay, owner 04.11: «Ann answers me and it never reaches my
    // inbox»): the person's answer itself stays on the owner until he marks it done — a chat taking the
    // answer and closing its waiting no longer hides it. Only a waiting closed with no word from the
    // person since it opened settles the conversation.
    core.db
      .prepare(
        `UPDATE conversations SET state = 'done', state_why = 'waiting-closed'
          WHERE id = (SELECT conversation_id FROM waitings WHERE id = ?) AND state = 'you'
            AND NOT EXISTS (SELECT 1 FROM waitings w
                             WHERE w.conversation_id = conversations.id AND w.status = 'open')
            AND NOT EXISTS (SELECT 1 FROM conversation_messages later
                             WHERE later.conversation_id = conversations.id AND later.direction = 'in'
                               AND later.at >= ?)`
      )
      .run(id, existing.sentAt ?? existing.createdAt)
    core.emit(`waiting.${status}`, 'waiting', id, closed)
    return closed
  })
}

/** Custom build (hq-plus-round6): the evening check's «Undo closes» — the same waiting open again, so
 *  its asking chat and reply polling stay as they were. */
export function reopenWaiting(core: PulseCore, id: string): PulseWaiting {
  return core.transaction(() => {
    const existing = getWaiting(core, id)
    if (!existing) {
      throw new Error(`pulse: no waiting ${id}`)
    }
    if (existing.status === 'open') {
      throw new Error(`pulse: waiting ${id} is already open`)
    }
    const reopened: PulseWaiting = {
      ...existing,
      status: 'open',
      resolution: null,
      resolvedAt: null
    }
    core.db
      .prepare('UPDATE waitings SET status = ?, resolution = NULL, resolved_at = NULL WHERE id = ?')
      .run('open', id)
    core.emit('waiting.reopened', 'waiting', id, reopened)
    return reopened
  })
}

// Why a cap: a long talk on one question must not grow its row without end; the oldest claims are the
// least likely to be read again.
const REPLY_CLAIMS_MAX = 100

/** Codex 16.12: what the waiting's answers so far took, kept when a newer answer replaces them. */
function claimsBefore(existing: PulseWaiting): string[] | null {
  if (existing.replyTs === null) {
    return existing.replyClaims ?? null
  }
  const all = [...(existing.replyClaims ?? []), existing.replyTs, ...(existing.replyParts ?? [])]
  return [...new Set(all)].slice(-REPLY_CLAIMS_MAX)
}

/** Makes `reply` the waiting's answer, unread; the answer it replaces keeps its claims. */
function writeReply(
  core: PulseCore,
  existing: PulseWaiting,
  reply: PulseWaitingReply
): PulseWaiting {
  const parts = reply.parts && reply.parts.length > 1 ? [...reply.parts] : null
  const claims = claimsBefore(existing)
  const replied: PulseWaiting = {
    ...existing,
    detail: withHqWaitingAsked(existing.detail, reply.asked),
    reply: reply.text,
    replyAuthor: reply.author,
    replyTs: reply.ts,
    repliedAt: core.clock.now(),
    replyDeliveredAt: null,
    replySkipped: false,
    replyDeliveredTo: null,
    replyLink: reply.link ?? null,
    replyAuthorId: reply.authorId ?? null,
    replyParts: parts,
    replyClaims: claims,
    replyNext: null
  }
  core.db
    .prepare(
      'UPDATE waitings SET detail = ?, reply = ?, reply_author = ?, reply_ts = ?, replied_at = ?, ' +
        'reply_delivered_at = NULL, reply_skipped = NULL, reply_delivered_to = NULL, reply_link = ?, reply_author_id = ?, ' +
        'reply_parts = ?, reply_claims = ?, reply_next = NULL WHERE id = ?'
    )
    .run(
      replied.detail,
      replied.reply,
      replied.replyAuthor,
      replied.replyTs,
      replied.repliedAt,
      reply.link ?? null,
      reply.authorId ?? null,
      parts?.join(',') ?? null,
      claims?.join(',') ?? null,
      existing.id
    )
  core.emit('waiting.replied', 'waiting', existing.id, replied)
  return replied
}

/** Custom build (clickup-waiting-queue, Codex 16.12 r1): a newer held answer that no longer carries the
 *  one held before it — that message fell out of the reader's view — keeps it in front, so an accepted
 *  answer is not lost. */
function withHeld(held: PulseWaitingReply, next: PulseWaitingReply): PulseWaitingReply {
  // Why both: a reader that names no parts sends every message since the waiting's answer.
  if (!held.parts || !next.parts) {
    return next
  }
  const carried = new Set(next.parts)
  // Codex 16.12 r2: only a batch that carries every held message replaces it; else both texts are kept
  // (a message in both may read twice — better than one never read).
  if (held.parts.every((ts) => carried.has(ts))) {
    return next
  }
  const link = hqJoinedClickUpReceipt(held.link, next.link)
  const sameAuthor = held.authorId === next.authorId && held.author === next.author
  const body = (reply: PulseWaitingReply) =>
    link && !sameAuthor && reply.authorId
      ? `${reply.author ?? 'Someone'} (${reply.authorId}): ${reply.text}`
      : reply.text
  return {
    ...next,
    ...(link ? { link } : {}),
    // Why fit, not cut (Codex 16.12 e-ed307520): the held answer's parts stay claimed, so its text
    // must stay visible too, not trimmed away by a long newer one.
    text: fitBodies([body(held), body(next)]),
    // Why: one author only lets the asking chat take the answer by itself.
    author: sameAuthor ? next.author : null,
    authorId: held.authorId === next.authorId ? (next.authorId ?? null) : null,
    parts: [...new Set([...held.parts, ...next.parts])]
  }
}

/** Custom build (hq-waiting-replies): keeps the person's newest answer; an older or repeated ts is
 *  ignored, so the scout re-reporting a thread changes nothing. Null when nothing changed.
 *  Custom build (clickup-waiting-queue, T5): an answer that asks to keep the unread one is held while
 *  the waiting's answer is unread, and replaces only an answer held before it — each reader sends every
 *  message since the waiting's answer, so the newer one carries the older. */
export function recordWaitingReply(
  core: PulseCore,
  id: string,
  reply: PulseWaitingReply
): PulseWaiting | null {
  return core.transaction(() => {
    const existing = getWaiting(core, id)
    if (!existing || existing.status !== 'open') {
      return null
    }
    if (conflictingSlackReply(existing.sourceRef, reply.link)) {
      return null
    }
    // The reader may have held an older snapshot while the owner promoted a queued answer.
    if (
      existing.replyTs &&
      holdWaiting(existing) &&
      Number(reply.ts) > Number(existing.replyTs) &&
      (parseSlackMessageRef(reply.link) ||
        (!reply.link && parseSlackThreadRef(existing.sourceRef))) &&
      reply.parts?.some((ts) => Number(ts) <= Number(existing.replyTs))
    ) {
      return null
    }
    observeAnswer(core, existing, reply)
    const newest = existing.replyNext?.ts ?? existing.replyTs
    if (newest !== null && Number(newest) >= Number(reply.ts)) {
      return null
    }
    const { keepUnread, ...answer } = reply
    const unread =
      existing.replyTs !== null && existing.repliedAt !== null && existing.replyDeliveredAt === null
    if (incomingManual() || (unread && holdWaiting(existing))) {
      recordOrigin(core, originKey(`waiting:${id}`, answer.ts), incomingOrigin(reply))
      pinIncoming(
        core,
        waitingKeys({
          id,
          sourceRef: existing.sourceRef,
          replyTs: answer.ts,
          replyLink: answer.link,
          replyParts: answer.parts ? [...answer.parts] : null
        })
      )
    }
    if ((keepUnread || holdWaiting(existing)) && unread) {
      const next = existing.replyNext ? withHeld(existing.replyNext, answer) : answer
      core.db
        .prepare('UPDATE waitings SET reply_next = ? WHERE id = ?')
        .run(JSON.stringify(next), id)
      const held: PulseWaiting = { ...existing, replyNext: next }
      core.emit('waiting.updated', 'waiting', id, held)
      return held
    }
    return writeReply(core, existing, answer)
  })
}

/** `replyTs`: only that answer counts as handled; a newer one that came meanwhile stays pending.
 *  `skipped` (router v3 T2b): handled without reaching a chat — Skip, a thanks — so no chat has it. */
export function markWaitingReplyDelivered(
  core: PulseCore,
  id: string,
  replyTs?: string,
  skipped = false,
  /** Codex 04.12: the chat that took it, when the owner sent it somewhere himself. */
  to?: string
): PulseWaiting | null {
  return core.transaction(() => {
    const current = getWaiting(core, id)
    if (current && holdWaiting(current)) {
      return null
    }
    return finishReviewedWaiting(core, id, replyTs, skipped, to)
  })
}

export function finishReviewedWaiting(
  core: PulseCore,
  id: string,
  replyTs: string | undefined,
  skipped: boolean,
  to?: string
): PulseWaiting | null {
  const existing = getWaiting(core, id)
  // Why (router v3 T2b, Codex 03.12): a Pass that delivers after a Skip of the same answer still says
  // a chat has it.
  const upgrade = !skipped && existing?.replySkipped === true
  if (
    !existing?.repliedAt ||
    (existing.replyDeliveredAt !== null && !upgrade) ||
    (replyTs !== undefined && existing.replyTs !== replyTs)
  ) {
    return null
  }
  const delivered: PulseWaiting = {
    ...existing,
    replyDeliveredAt: core.clock.now(),
    replySkipped: skipped,
    replyDeliveredTo: to ?? null
  }
  core.db
    .prepare(
      'UPDATE waitings SET reply_delivered_at = ?, reply_skipped = ?, reply_delivered_to = ? WHERE id = ?'
    )
    .run(delivered.replyDeliveredAt, skipped ? 1 : null, to ?? null, id)
  core.emit('waiting.replyDelivered', 'waiting', id, delivered)
  // Custom build (clickup-waiting-queue, T5): the answer held behind this one is next. Codex 16.12 r1:
  // only while the waiting is open — a closed one is neither passed nor shown; r2: the held answer stays
  // on the row (not deleted), so it is not lost. The handled answer is what is returned.
  if (delivered.replyNext && delivered.status === 'open') {
    observeAnswer(core, delivered, delivered.replyNext)
    writeReply(core, delivered, delivered.replyNext)
  }
  return delivered
}

/** Newest first. */
export function listWaitings(core: PulseCore, filter: PulseWaitingFilter = {}): PulseWaiting[] {
  const where: string[] = []
  const bindings: SqliteBindings = []
  const add = (column: string, value: string | undefined): void => {
    if (value !== undefined) {
      where.push(`${column} = ?`)
      bindings.push(value)
    }
  }
  add('status', filter.status)
  add('direction', filter.direction)
  add('person_id', filter.personId)
  add('project', filter.project)
  const whereSql = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''
  const sql = `${WAITING_SELECT}${whereSql} ORDER BY created_at DESC, rowid DESC`
  return core.db
    .prepare(sql)
    .all(...bindings)
    .map(toWaiting)
}
