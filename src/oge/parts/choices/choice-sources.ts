import type { PulseSource } from '../../read-orca/pulse-source'
import type { OgeRow } from '../../store/oge-tx'
import { liveSince } from '../shadow/live-since'
import { inLedger, keepAct, keepDecision, keepMessage, keepWords } from './ledger'
import { orcaDecision, readCard, type MessageKey } from './read-card'

const field = (name: string): string =>
  `CASE WHEN json_valid(t.ref_id) THEN json_extract(t.ref_id, '$.${name}') END`
const rows = (fields: string, from: string): string =>
  `(SELECT json_group_array(json_object(${fields})) FROM ${from})`
/** The ledger's first day, 24.12.2026: a card dealt with before it holds nothing for the ledger. */
const FIRST_DAY = Date.UTC(2026, 11, 24)
const sentAt = (ts: string): number => (/^\d+\.\d+$/.test(ts) ? Number(ts) * 1000 : 0)

/** The messages of a card that came in since `since`; one put on a card later is incoming too. */
export function incomingOn(row: OgeRow, since: number): MessageKey[] {
  return readCard(row).flatMap(({ messages, madeAt }) =>
    messages.filter(({ ts }) => madeAt >= since || sentAt(ts) >= since)
  )
}

/** Why all of a card's records in one read: they land in several tables in any order. */
export const CHOICE_CARDS: PulseSource = {
  name: 'choice_cards',
  from: `inbox t LEFT JOIN waitings w ON t.kind = 'hq-waiting-reply' AND w.id = ${field('waitingId')}`,
  columns: `t.id, t.kind, t.ref_id, t.created_at, t.done_at, t.done_action, w.resolved_at, w.reply_ts, w.reply_parts,
    ${rows(
      `'at', json_extract(e.payload, '$.doneAt'), 'raw', json_extract(e.payload, '$.doneAction'),
       'ref', json_extract(e.payload, '$.refId'), 'made', json_extract(e.payload, '$.createdAt')`,
      "events e WHERE e.kind = 'inbox.done' AND e.entity_id = t.id"
    )} AS closes,
    ${rows(
      `'at', json_extract(e.payload, '$.replyDeliveredAt'), 'ts', json_extract(e.payload, '$.replyTs'),
       'skipped', json_extract(e.payload, '$.replySkipped'), 'to', json_extract(e.payload, '$.replyDeliveredTo'),
       'asker', json_extract(e.payload, '$.agentSessionId'), 'parts', json_extract(e.payload, '$.replyParts')`,
      "events e WHERE e.kind = 'waiting.replyDelivered' AND e.entity_id = w.id ORDER BY e.seq"
    )} AS passes,
    ${rows(
      "'at', c.at, 'chat', c.session_id",
      `chat_events c WHERE c.channel = ${field('channel')} AND c.ts = ${field('ts')} AND c.kind = 'owner_choice'`
    )} AS picks,
    ${rows(
      "'at', c.at, 'chat', c.session_id",
      `chat_events c WHERE c.channel = ${field('channel')}
         AND c.thread_ts = COALESCE(${field('threadTs')}, ${field('ts')}) AND c.kind = 'bind_choice'`
    )} AS binds,
    ${rows(
      "'at', a.at, 'chat', a.chat",
      `slack_ai_marks a WHERE a.channel = ${field('channel')} AND a.ts = ${field('ts')} AND a.via = 'owner'`
    )} AS marks,
    (SELECT json_object('at', r.at, 'target', r.target, 'how', r.how) FROM router_log r
     WHERE r.key = 'slack:' || ${field('channel')} || ':' || ${field('ts')}) AS route`,
  where: `t.kind IN ('hq-intake', 'hq-waiting-reply', 'slack-request')
    AND (t.done_at IS NULL OR t.done_at >= ${FIRST_DAY} OR t.created_at >= ${FIRST_DAY})`,
  changedSince: 't.created_at >= :since OR t.done_at >= :since OR t.done_at IS NULL',
  apply: (row, tx) => {
    const since = liveSince(tx)
    if (since === null) {
      return
    }
    const card = { id: String(row.id), at: Number(row.created_at) }
    for (const message of incomingOn(row, since)) {
      keepMessage(tx, message, String(row.kind), card)
    }
    const seen = readCard(row)
    const said = orcaDecision(row)
    for (const message of said ? seen[0]!.messages : []) {
      keepDecision(tx, message, said!)
    }
    for (const { messages, words, acts } of seen) {
      for (const message of messages.filter((one) => inLedger(tx, one))) {
        keepWords(tx, message, words)
        // What was done in an earlier round says nothing about this one.
        acts.filter(({ at }) => at >= since).forEach((act) => keepAct(tx, message, act))
      }
    }
  }
}

/** Orca+'s decisions and marks by message. Mostly the message has a card; the rest came in without one. */
export const CHOICE_ROUTES: PulseSource = {
  name: 'choice_routes',
  from: 'router_log t',
  columns: 't.key, t.at, t.target, t.how, t.chosen, t.outcome, t.outcome_at',
  where: "t.key LIKE 'slack:%'",
  changedSince: 't.at >= :since OR t.outcome_at >= :since',
  apply: (row, tx) => {
    const [, channel, ts] = String(row.key).split(':')
    const message = { channel: channel!, ts: ts! }
    const since = liveSince(tx)
    if (since === null || (sentAt(message.ts) < since && !inLedger(tx, message))) {
      return
    }
    keepMessage(tx, message, 'no-card', null)
    keepDecision(tx, message, {
      at: Number(row.at),
      target: String(row.target),
      how: String(row.how)
    })
    if (row.outcome === 'auto' || row.outcome === 'sent-first') {
      const chat = row.chosen === null ? null : String(row.chosen)
      keepAct(tx, message, {
        at: Number(row.outcome_at),
        act: 'router',
        chat,
        raw: String(row.outcome)
      })
    }
  }
}

/** Why not `reply`: that mark sits on the first line of a thread, which may be our own. */
export const CHOICE_MARKS: PulseSource = {
  name: 'choice_marks',
  from: 'slack_ai_marks t',
  columns: 't.channel, t.ts, t.chat, t.via, t.at',
  where: "t.via IN ('owner', 'router', 'answer')",
  changedSince: 't.at >= :since',
  apply: (row, tx) => {
    const message = { channel: String(row.channel), ts: String(row.ts) }
    const since = liveSince(tx)
    if (since === null || sentAt(message.ts) < since || inLedger(tx, message)) {
      return
    }
    keepMessage(tx, message, 'no-card', null)
    const act = row.via === 'owner' ? 'chat' : 'router'
    keepAct(tx, message, { at: Number(row.at), act, chat: String(row.chat), raw: 'mark' })
  }
}
