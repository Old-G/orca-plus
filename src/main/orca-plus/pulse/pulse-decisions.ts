// Custom build (pulse): decisions — ones an agent or the owner logs, and every approval of a draft.
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type {
  PulseApprovalOutcome,
  PulseDecision,
  PulseDecisionInput,
  PulseDecisionKind,
  PulseDraft
} from '../../../shared/pulse-types'
import {
  parseOutgoingSentContext,
  type OutgoingSentContext
} from '../../../shared/outgoing-approval/outgoing-sent-context'
import type { OutgoingDraftCall } from '../../../shared/outgoing-approval/outgoing-action'
import type { PulseCore } from './pulse-core'
import { recordSentInLedger } from './pulse-outbox'
import { isDeepStrictEqual } from 'node:util'
import { getDraft, moveDraft } from './pulse-drafts'
import { integer, oneOf, optionalOneOf, optionalText, text } from './pulse-row-fields'

const KINDS = ['decision', 'approval'] as const

export type PulseDecisionListOptions = {
  limit?: number
  unmirrored?: boolean
  kind?: PulseDecisionKind
  draftId?: string
  /** Only decisions made at or after this time (the decided_at index). */
  since?: number
}
const OUTCOMES = ['approved', 'edited', 'rejected'] as const

function toDecision(row: SqliteRow): PulseDecision {
  return {
    id: text(row, 'id'),
    kind: oneOf(row, 'kind', KINDS),
    title: text(row, 'title'),
    body: optionalText(row, 'body'),
    outcome: optionalOneOf(row, 'outcome', OUTCOMES),
    project: optionalText(row, 'project'),
    personId: optionalText(row, 'person_id'),
    draftId: optionalText(row, 'draft_id'),
    source: text(row, 'source'),
    decidedAt: integer(row, 'decided_at'),
    mirroredPath: optionalText(row, 'mirrored_path'),
    sentContext: parseOutgoingSentContext(optionalText(row, 'context'))
  }
}

function insertDecision(core: PulseCore, decision: PulseDecision): void {
  core.db
    .prepare(
      'INSERT INTO decisions (id, kind, title, body, outcome, project, person_id, draft_id, ' +
        'source, decided_at, context) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      decision.id,
      decision.kind,
      decision.title,
      decision.body,
      decision.outcome,
      decision.project,
      decision.personId,
      decision.draftId,
      decision.source,
      decision.decidedAt,
      decision.sentContext ? JSON.stringify(decision.sentContext) : null
    )
  core.emit('decision.logged', 'decision', decision.id, decision)
}

export function logDecision(core: PulseCore, input: PulseDecisionInput): PulseDecision {
  return core.transaction(() => {
    const decision: PulseDecision = {
      id: core.clock.newId(),
      kind: 'decision',
      title: input.title,
      body: input.body ?? null,
      outcome: null,
      project: input.project ?? null,
      personId: input.personId ?? null,
      draftId: null,
      source: input.source,
      decidedAt: core.clock.now(),
      mirroredPath: null,
      sentContext: null
    }
    insertDecision(core, decision)
    return decision
  })
}

/**
 * The owner's answer to a pending draft: approved as is, approved with `editedBody`, or rejected.
 * The draft's move and its approval record land together or not at all.
 */
export type PhoneDecision = {
  deviceId: string
  pairedAt: number
  grant: string
  expected: PulseDraft
}

export function decideDraft(
  core: PulseCore,
  draftId: string,
  outcome: PulseApprovalOutcome,
  editedBody?: string,
  sentContext: OutgoingSentContext | null = null,
  phone?: PhoneDecision,
  ledger: 'now' | 'caller' = 'now'
): { draft: PulseDraft; decision: PulseDecision } {
  if (outcome === 'edited' && !editedBody?.trim()) {
    throw new Error('pulse: an edited approval needs the edited text')
  }
  const decided = core.transaction(() => {
    if (phone) {
      const grant = core.db
        .prepare('SELECT grant_id FROM hq_phone_access WHERE device=? AND paired_at=?')
        .get(phone.deviceId, phone.pairedAt)
      if (
        grant?.grant_id !== phone.grant ||
        !isDeepStrictEqual(getDraft(core, draftId), phone.expected)
      ) {
        throw new Error('Feed approval changed')
      }
      core.db
        .prepare('INSERT INTO hq_phone_decisions(draft_id,grant_id) VALUES (?,?)')
        .run(draftId, phone.grant)
    }
    const draft = moveDraft(
      core,
      draftId,
      outcome === 'rejected' ? 'rejected' : 'approved',
      outcome === 'edited' ? editedBody : undefined
    )
    const decision: PulseDecision = {
      id: core.clock.newId(),
      kind: 'approval',
      title: draft.title ?? `${draft.kind} → ${draft.target ?? 'no target'}`,
      body: draft.body,
      outcome,
      // Custom build (hq-request-ledger): a held call's draft has no project; its chat's workspace does.
      project: draft.project ?? sentContext?.hqProject ?? null,
      personId: draft.personId,
      draftId: draft.id,
      source: sentContext?.autoApproved ? 'auto' : 'owner',
      decidedAt: core.clock.now(),
      mirroredPath: null,
      sentContext
    }
    core.emit('draft.decided', 'draft', draft.id, draft)
    insertDecision(core, decision)
    return { draft, decision }
  })
  // Custom build (hq-request-ledger): the sent message joins its conversation as the owner's.
  // Why: an auto-approved action is no sent message; only the audit row stays.
  if (outcome !== 'rejected' && ledger === 'now' && !sentContext?.autoApproved) {
    recordSentInLedger(core, decided.decision, sentContext)
  }
  return decided
}

/** Custom build (hq-sent-history): where an older approval went, worked out after it was decided. */
export function setDecisionContext(
  core: PulseCore,
  id: string,
  context: OutgoingSentContext
): void {
  core.db.prepare('UPDATE decisions SET context = ? WHERE id = ?').run(JSON.stringify(context), id)
}

/** Like setDecisionContext, and followers (HQ+'s feed) hear of it. */
export function setDecisionContextNotified(
  core: PulseCore,
  id: string,
  context: OutgoingSentContext
): void {
  core.transaction(() => {
    core.db
      .prepare('UPDATE decisions SET context = ? WHERE id = ?')
      .run(JSON.stringify(context), id)
    core.emit('decision.context', 'decision', id, context)
  })
}

/** Records where the decision was mirrored in HQ (4.4). */
export function setDecisionMirror(core: PulseCore, id: string, path: string): void {
  core.transaction(() => {
    core.db.prepare('UPDATE decisions SET mirrored_path = ? WHERE id = ?').run(path, id)
    const row = core.db.prepare('SELECT * FROM decisions WHERE id = ?').get(id)
    if (!row) {
      throw new Error(`pulse: no decision ${id}`)
    }
    core.emit('decision.mirrored', 'decision', id, toDecision(row))
  })
}

/** Custom build (agent-permission): decisions whose answer was still on its way to the asking chat. */
export function listUndeliveredPermissions(core: PulseCore): PulseDecision[] {
  return core.db
    .prepare(
      `SELECT * FROM decisions WHERE kind = 'approval' AND context LIKE '%"permissionDelivery":"pending"%'`
    )
    .all()
    .map(toDecision)
}

/** Custom build (phone-permission): answers a phone gave that their chats have not taken yet. */
export function listPhonePermissions(core: PulseCore): PulseDecision[] {
  return core.db
    .prepare(
      `SELECT * FROM decisions WHERE kind = 'approval' AND context LIKE '%"permissionPhone":%'`
    )
    .all()
    .map(toDecision)
}

/** Custom build (outgoing-venue): whether the owner ever moved a message of the chat this call comes from. */
export function chatMovedMessage(
  core: PulseCore,
  call: Pick<OutgoingDraftCall, 'agentSessionId' | 'sessionId'>
): boolean {
  return core.db
    .prepare(
      `SELECT * FROM decisions WHERE kind = 'approval' AND context LIKE '%"movedTo":"%' ORDER BY rowid DESC`
    )
    .all()
    .map(toDecision)
    .some(({ sentContext, draftId }) => {
      if (!sentContext?.movedTo) {
        return false
      }
      const from = draftId ? getDraft(core, draftId)?.call : null
      return (
        (call.agentSessionId !== null && sentContext.agentSessionId === call.agentSessionId) ||
        (call.sessionId !== null && from?.sessionId === call.sessionId)
      )
    })
}

/** Newest first, at most `limit`. */
export function listDecisions(
  core: PulseCore,
  options: PulseDecisionListOptions = {}
): PulseDecision[] {
  const where = [
    options.unmirrored ? 'mirrored_path IS NULL' : null,
    options.kind ? 'kind = ?' : null,
    options.draftId ? 'draft_id = ?' : null,
    options.since !== undefined ? 'decided_at >= ?' : null
  ].filter((clause): clause is string => clause !== null)
  const whereSql = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''
  const sql = `SELECT * FROM decisions${whereSql} ORDER BY decided_at DESC, rowid DESC LIMIT ?`
  const bindings = [
    ...(options.kind ? [options.kind] : []),
    ...(options.draftId ? [options.draftId] : []),
    ...(options.since !== undefined ? [options.since] : []),
    options.limit ?? 100
  ]
  return core.db
    .prepare(sql)
    .all(...bindings)
    .map(toDecision)
}
