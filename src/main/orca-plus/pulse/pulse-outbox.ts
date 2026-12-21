// Custom build (hq-request-ledger): what went out through Approve and where. An approved message is
// the owner's message in its conversation; the waiting its chat records next takes the exact text,
// the draft, the decision and the place from it, so nobody retypes «what we asked» — also from a
// message no card held, which the call's own result put in the ledger (pulse-sent.ts).
import { hqPlaceKey } from '../../../shared/hq-ledger'
import { waitingQuestionAddress } from '../../../shared/pulse-waiting-similarity'
import type { PulseWaiting, PulseWaitingInput } from '../../../shared/pulse-types'
import {
  parseOutgoingSentContext,
  type OutgoingSentContext
} from '../../../shared/outgoing-approval/outgoing-sent-context'
import type { PulseCore } from './pulse-core'
import { ingestLedgerSignal } from './pulse-ledger'

/** Why: a chat records its waiting right after the send; older sends belong to another question. */
export const HQ_OUTBOX_PAIR_MS = 30 * 60_000
export const HQ_SENT_READER = 'sent'

export type HqWaitingExpects = 'approve' | 'merge' | 'access' | 'data' | 'answer'

/** What a waiting waits for, from its own words. No `\b`: it does not see Cyrillic word edges. */
export function hqWaitingExpects(title: string): HqWaitingExpects {
  const text = title.toLowerCase()
  if (/(approve|\u0430\u043f\u0440\u0443\u0432|\u043e\u0434\u043e\u0431\u0440)/.test(text)) {
    return 'approve'
  }
  if (
    /(merge|\u0432\u043b\u0438\u0442\u044c|\u0432\u043b\u0435\u0439|\u043c\u0435\u0440\u0436|\u0441\u043c\u0435\u0440\u0436)/.test(
      text
    )
  ) {
    return 'merge'
  }
  if (
    /(access|\u0434\u043e\u0441\u0442\u0443\u043f|\u043a\u043b\u044e\u0447|\u0442\u043e\u043a\u0435\u043d|token|key|\u043f\u0440\u0430\u0432\u0430)/.test(
      text
    )
  ) {
    return 'access'
  }
  if (
    /(\u0444\u0430\u0439\u043b|\u0432\u044b\u0433\u0440\u0443\u0437|\u0441\u043f\u0438\u0441\u043e\u043a|\u0434\u0430\u043d\u043d\u044b\u0435|data|file|export|csv)/.test(
      text
    )
  ) {
    return 'data'
  }
  return 'answer'
}

/** A DM's linked task describes the work. Only the Slack receipt identifies its channel. */
function slackDmRecipient(context: OutgoingSentContext): string | null {
  return context.service === 'Slack' &&
    context.movedTo !== 'clickup' &&
    /^[UW][A-Z0-9]{6,}$/.test(context.targetId ?? '')
    ? context.targetId
    : null
}

/** The conversation an approved message went to; null for a DM opened by user id or a host call. */
export function hqSentPlaceKey(context: OutgoingSentContext | null): string | null {
  if (!context?.targetId || slackDmRecipient(context)) {
    return null
  }
  if (/^[CDG][A-Z0-9]{6,}$/.test(context.targetId) && context.threadTs) {
    return `slack:${context.targetId}:${context.threadTs}`
  }
  return context.taskId ? `clickup:${context.taskId}` : hqPlaceKey(context.taskUrl)
}

/** After an approval: the sent text joins its conversation as the owner's message. */
export function recordSentInLedger(
  core: PulseCore,
  decision: { id: string; body: string | null; decidedAt: number; project: string | null },
  context: OutgoingSentContext | null
): void {
  const key = hqSentPlaceKey(context)
  if (!key || !decision.body) {
    return
  }
  ingestLedgerSignal(core, {
    key,
    ts: `sent:${decision.id}`,
    at: decision.decidedAt,
    author: null,
    authorId: null,
    fromOwner: true,
    text: decision.body,
    link: null,
    reader: 'approve',
    forOwner: false,
    project: decision.project,
    title: (context?.taskName ?? decision.body).slice(0, 120),
    // Custom build (hq-request-ledger): the sending chat holds it; the call's result replaces this row.
    sessionId: context?.agentSessionId ?? null,
    decisionId: decision.id
  })
}

type HqOutboxSend = {
  at: number
  ts: string | null
  decisionId: string | null
  draftId: string | null
  text: string | null
  place: string | null
  /** What the waiting may keep as its `source_ref`: a place it can be opened by. */
  ref: string | null
}

function str(value: unknown): string | null {
  return value == null ? null : String(value)
}

/** A known DM participant can disprove a match even when the thread id looks right. */
export function recipientFits(
  core: PulseCore,
  personId: string | null | undefined,
  place: string | null
): boolean {
  const dm = place && /^slack:(D[A-Z0-9]+):/.exec(place)
  if (!personId || !dm) {
    return true
  }
  return !core.db
    .prepare(
      `SELECT 1 FROM people p JOIN conversations c ON c.key LIKE ?
     JOIN conversation_messages m ON m.conversation_id=c.id
     WHERE p.id=? AND m.direction='in' AND m.author_id GLOB '[UW]*'
       AND m.author_id<>p.slack_user_id LIMIT 1`
    )
    .get(`slack:${dm[1]}:%`, personId)
}

/** The ref a waiting keeps for a place: a Slack thread, a ClickUp comment (the form the ClickUp
 *  reply poller reads), or a link that names the same place. */
export function sentPlaceRef(place: string, ts: string, link: string | null): string | null {
  if (place.startsWith('slack:')) {
    return place
  }
  const comment = /^comment:([0-9A-Za-z]+)$/.exec(ts)
  if (place.startsWith('clickup:') && comment) {
    return `${place}:${comment[1]}`
  }
  return link && hqPlaceKey(link) === place ? link : null
}

function ledgerSends(
  core: PulseCore,
  sessionId: string,
  now: number,
  message: string | null
): HqOutboxSend[] {
  const rows = core.db
    .prepare(
      `SELECT m.text, m.at, m.ts, m.link, m.decision_id, c.key, d.draft_id
         FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
         LEFT JOIN decisions d ON d.id = m.decision_id
        WHERE m.session_id = ? AND m.direction = 'out' AND m.at <= ? AND (m.at >= ? OR m.ts = ?)
          AND NOT EXISTS (SELECT 1 FROM waitings w
                           WHERE w.conversation_id = m.conversation_id
                             AND (w.sent_ts = m.ts OR (w.sent_ts IS NULL AND w.sent_at = m.at)))
          AND (m.decision_id IS NULL
               OR NOT EXISTS (SELECT 1 FROM waitings w WHERE w.decision_id = m.decision_id))`
    )
    .all(sessionId, now, now - HQ_OUTBOX_PAIR_MS, message)
  return rows.map((row) => {
    const place = String(row.key)
    const ts = String(row.ts)
    return {
      at: Number(row.at),
      ts: ts.startsWith('sent:') || place.startsWith('gmail:') ? null : ts,
      decisionId: str(row.decision_id),
      draftId: str(row.draft_id),
      text: str(row.text),
      place,
      ref: sentPlaceRef(place, ts, str(row.link))
    }
  })
}

/** Approvals without a confirmed message can supply a draft but never a read boundary. */
function pendingApprovals(
  core: PulseCore,
  sessionId: string,
  since: number,
  fits: (place: string | null, slackUser?: string | null) => boolean
): HqOutboxSend[] {
  const pending: HqOutboxSend[] = []
  const rows = core.db
    .prepare(
      `SELECT d.id, d.draft_id, d.body, d.decided_at, d.context FROM decisions d
        WHERE d.kind = 'approval' AND d.source <> 'auto' AND d.outcome IN ('approved', 'edited') AND d.decided_at >= ?
          AND NOT EXISTS (SELECT 1 FROM waitings w WHERE w.decision_id = d.id)
          AND NOT EXISTS (SELECT 1 FROM conversation_messages m WHERE m.decision_id = d.id)
        ORDER BY d.decided_at DESC`
    )
    .all(since)
  for (const row of rows) {
    const context = parseOutgoingSentContext(str(row.context))
    // Why (Codex 19.12): an answer to a chat's own go-ahead request is no message to anyone.
    if (context?.agentSessionId !== sessionId || context.permissionDelivery) {
      continue
    }
    const place = hqSentPlaceKey(context)
    if (!fits(place, slackDmRecipient(context))) {
      continue
    }
    pending.push({
      at: Number(row.decided_at),
      ts: null,
      decisionId: String(row.id),
      draftId: str(row.draft_id),
      text: str(row.body),
      place,
      ref: place && place.startsWith('slack:') ? place : null
    })
  }
  return pending
}

/** Resolve before deduplication so two implicitly addressed questions keep their own sends. */
export function waitingSend(
  core: PulseCore,
  input: PulseWaitingInput,
  now: number
): HqOutboxSend | null {
  if (input.direction !== 'on-them' || !input.agentSessionId) {
    return null
  }
  const own = waitingQuestionAddress(input)
  if (own && !own.place) {
    return null
  }
  const service = /^(?:slack|clickup|gitlab|gmail)$/.test(input.source) ? input.source : null
  if (service && own?.place && !own.place.startsWith(`${service}:`)) {
    return null
  }
  const fits = (place: string | null, slackUser?: string | null): boolean =>
    (!own || place === own.place) &&
    (!service || (slackUser ? 'slack' : place?.split(':')[0]) === service) &&
    (!slackUser ||
      !input.personId ||
      !core.db
        .prepare('SELECT 1 FROM people WHERE id=? AND slack_user_id<>?')
        .get(input.personId, slackUser))
  const sends = ledgerSends(core, input.agentSessionId, now, own?.message ?? null).filter((send) =>
    recipientFits(core, input.personId, send.place)
  )
  if (own?.message) {
    const exact = sends.filter((s) => {
      if (s.ts !== own.message) {
        return false
      }
      // A top-level DM may share the conversation of an earlier message in this channel.
      return (
        fits(s.place) ||
        (own.place?.startsWith('slack:D') &&
          own.place.endsWith(`:${own.message}`) &&
          s.place?.split(':')[1] === own.place.split(':')[1])
      )
    })
    // A compact Slack ref may denote the thread, not the posted reply.
    if (exact.length || !own.ref.startsWith('slack:')) {
      return exact.length === 1 ? exact[0] : null
    }
    if (
      core.db
        .prepare(
          `SELECT 1 FROM waitings w JOIN conversations c ON c.id=w.conversation_id
       WHERE c.key=? AND w.sent_ts=? LIMIT 1`
        )
        .get(own.place, own.message)
    ) {
      return null
    }
  }
  const candidates = sends.filter((s) => fits(s.place))
  const approved = pendingApprovals(
    core,
    input.agentSessionId,
    now - HQ_OUTBOX_PAIR_MS,
    fits
  ).filter((send) => recipientFits(core, input.personId, send.place))
  const possible = [...candidates, ...approved]
  return possible.length === 1 ? possible[0] : null
}

/** Called inside the transaction that inserted the waiting. */
export function pairWaitingWithSend(
  core: PulseCore,
  waiting: Pick<PulseWaiting, 'id' | 'title' | 'direction'>,
  send: HqOutboxSend | null
): void {
  core.db
    .prepare('UPDATE waitings SET expects = ? WHERE id = ?')
    .run(hqWaitingExpects(waiting.title), waiting.id)
  if (!send) {
    return
  }
  const conversation = send.place
    ? core.db.prepare('SELECT id FROM conversations WHERE key = ?').get(send.place)
    : undefined
  const conversationId = conversation ? String(conversation.id) : null
  core.db
    .prepare(
      `UPDATE waitings SET decision_id = ?, draft_id = ?, sent_text = ?, sent_at = ?, sent_ts = ?,
         source_ref = COALESCE(source_ref, ?), conversation_id = COALESCE(conversation_id, ?)
       WHERE id = ?`
    )
    .run(
      send.decisionId,
      send.draftId,
      send.text,
      send.ts || send.place?.startsWith('gmail:') ? send.at : null,
      send.ts,
      send.ref,
      conversationId,
      waiting.id
    )
  // Custom build (hq-request-ledger): asked there and waiting — the conversation is on them now.
  if (conversationId && waiting.direction !== 'on-me') {
    const moved = core.db
      .prepare(
        `UPDATE conversations SET state = 'wait', state_why = NULL
          WHERE id = ? AND state IN ('fyi', 'done')`
      )
      .run(conversationId).changes
    if (moved > 0) {
      core.emit('conversation.updated', 'conversation', conversationId, { state: 'wait' })
    }
  }
}
