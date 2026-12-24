import { parseSlackMessageRef, parseSlackThreadRef } from '../../../shared/hq-waiting-replies'
import type { PulseSource } from '../../read-orca/pulse-source'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { isService, serviceRoot, taskNamed } from './service-card'
import { addLine, closeCard, type IncomingLine } from './talk-store'

type Json = Record<string, unknown>
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)
const size = (value: unknown): number => (Array.isArray(value) ? value.length : 0)
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null

const SLACK_CHANNEL = /^[CDG][A-Z0-9]+$/
const SLACK_USER = /^[UW][A-Z0-9]{6,}$/

type Line = Omit<IncomingLine, 'card' | 'cardAt' | 'doneAt'>

/** A comment in GitLab or ClickUp, or a page a chat passed on: always one line. */
function serviceLine(card: Json, channel: string, ts: string, madeAt: number): Line {
  const url = text(card.permalink)
  return {
    channel,
    ts,
    root: serviceRoot(channel, url),
    sameTask: channel === 'clickup' ? taskNamed(text(card.source)) : null,
    // Why not always its own: a page passed on has no time of writing, and its card says 0.
    at: Math.round(Number(card.at) || madeAt),
    text: String(card.text),
    attached: size(card.files) + size(card.links),
    summary: null,
    answer: false,
    author: text(card.author) ?? '',
    authorId: null,
    authorName: text(card.author),
    url
  }
}

/** A request card; the lines Orca+ already joined come apart again, one per message. */
function intakeLines(card: Json, madeAt: number): Line[] | null {
  const channel = text(card.channel)
  const ts = text(card.ts)
  const said = typeof card.text === 'string' ? card.text : null
  if (!channel || !ts || said === null || typeof card.at !== 'number') {
    return null
  }
  if (isService(channel)) {
    return [serviceLine(card, channel, ts, madeAt)]
  }
  if (!SLACK_CHANNEL.test(channel)) {
    return []
  }
  const threadTs = text(card.threadTs)
  const parts = Array.isArray(card.dmParts) ? card.dmParts.filter(isObject) : []
  // A whole conversation under its newest author, an answer passed on under its newest message, or a
  // burst whose messages cannot be told apart.
  const several = text(card.conversationId) !== null || card.aiVia === 'answer'
  const joined = several || (!parts.length && size(card.more) > 0)
  const authorId = text(card.authorSlackId)
  const common = {
    channel,
    summary: joined ? `card:${ts}` : null,
    answer: false,
    author: authorId ?? text(card.author) ?? '',
    authorId: several ? null : authorId,
    authorName: text(card.author)
  }
  const line = (part: Json, partTs: string, at: number, body: string): Line => ({
    ...common,
    ts: partTs,
    root: threadTs === partTs ? null : threadTs,
    at: Math.round(at),
    text: body,
    attached: size(part.files) + size(part.links),
    url: text(part.permalink)
  })
  if (joined || !parts.length) {
    return [line(card, ts, card.at, said)]
  }
  let start = 0
  const lines: Line[] = []
  for (const part of parts) {
    const length = Number(part.length)
    const partTs = text(part.ts)
    if (!partTs || typeof part.at !== 'number' || !Number.isInteger(length)) {
      return null
    }
    lines.push(line(part, partTs, part.at, said.slice(start, start + length)))
    start += length + 1
  }
  return lines
}

/** An answer to a question of ours: Orca+ shows it on the waiting, never as a request card. It may be
 *  several messages in one text or a reaction to the question, so it is a line of its own. */
function replyLines(card: Json, row: OgeRow, tx: OgeTx): Line[] | null {
  const reply = text(card.reply)
  const ts = text(card.replyTs)
  if (!reply || !ts || !/^\d+\.\d+$/.test(ts)) {
    return null
  }
  const line = { summary: `wait:${row.id}`, answer: true, ts, at: Math.round(Number(ts) * 1000) }
  const name = text(card.author) ?? ''
  // The waiting knows who answered, as long as this is still its answer.
  const answeredBy = row.reply_ts === ts ? text(row.reply_author_id) : null
  const slackId = answeredBy && SLACK_USER.test(answeredBy) ? answeredBy : null
  const others = [...reply.matchAll(/^(\p{Lu}[\p{L}\p{M} .'-]{1,40}): /gmu)].some(
    (hit) => hit[1] !== name
  )
  // Several messages come as one text, each under the author's name.
  const words = `\n${reply}`.replaceAll(`\n${name}: `, '\n').slice(1)
  // Without a link of its own it is where the question was asked.
  const url = text(card.replyLink) ?? text(card.link) ?? text(card.questionLink)
  if (!url) {
    // Why no words without a Slack author: it may be a letter, and letters are not copied.
    const waiting = String(card.waitingId ?? row.id)
    return [
      {
        ...line,
        channel: `wait-${waiting}`,
        root: null,
        author: slackId ?? waiting,
        authorId: others ? null : slackId,
        authorName: slackId ? name : null,
        text: slackId ? words : '',
        attached: 0,
        url
      }
    ]
  }
  const thread = parseSlackThreadRef(url)
  const channel = thread?.channel ?? /[?&]channel=([CDG][A-Z0-9]+)/.exec(url)?.[1]
  if (!channel) {
    return [] // an answer in ClickUp or GitLab
  }
  // Why: under a plain DM link the answer is as likely the next line of the talk as a thread.
  const top = !url.includes('thread_ts=') && channel.startsWith('D')
  const root = top || !thread || thread.threadTs === ts ? null : thread.threadTs
  const known =
    tx.all(
      `SELECT author AS id, author_name FROM talks_line
       WHERE channel = ? AND author_name = ? AND author <> author_name LIMIT 1`,
      channel,
      name
    )[0] ?? tx.all('SELECT slack_user_id AS id FROM person WHERE name = ?', name)[0]
  const authorId = slackId ?? text(known?.id)
  const who = { author: authorId ?? name, authorId: others ? null : authorId, authorName: name }
  return [{ ...line, ...who, channel, root, text: words, attached: 0, url }]
}

/** The lines of one inbox row, or null when it cannot be read. */
export function cardLines(row: OgeRow, tx: OgeTx): IncomingLine[] | null {
  let card: unknown
  try {
    card = JSON.parse(String(row.ref_id))
  } catch {
    return null
  }
  if (!isObject(card)) {
    return null
  }
  const lines =
    row.kind === 'hq-waiting-reply'
      ? replyLines(card, row, tx)
      : intakeLines(card, Number(row.created_at))
  const doneAt = row.done_at === null ? null : Number(row.done_at)
  const from = { card: String(row.id), cardAt: Number(row.created_at), doneAt }
  return lines?.map((line) => ({ ...line, ...from })) ?? null
}

/** Messages of people as Orca+ carded them: since 02.12 its ledger holds only our own lines. */
export const INBOX_CARDS: PulseSource = {
  name: 'inbox_cards',
  // Why CASE: in a plain AND one broken row may be parsed first, and that stops the whole read.
  from: `inbox t LEFT JOIN waitings w ON w.id = CASE WHEN t.kind = 'hq-waiting-reply'
    AND json_valid(t.ref_id) THEN json_extract(t.ref_id, '$.waitingId') END`,
  // Why the newest row: a card raised again is a second row under the same key, and only it is current.
  columns: `t.id, t.kind, t.ref_id, t.created_at, w.reply_ts, w.reply_author_id, (SELECT l.done_at FROM inbox l
    WHERE l.dedupe_key = t.dedupe_key ORDER BY l.created_at DESC LIMIT 1) AS done_at`,
  where: "t.kind IN ('hq-intake', 'hq-waiting-reply')",
  changedSince: 't.created_at >= :since OR t.done_at >= :since OR t.done_at IS NULL',
  apply: (row, tx) => {
    const lines = cardLines(row, tx)
    if (!lines) {
      const id = String(row.id)
      tx.event('talk.unreadable', 'talk', id, { kind: String(row.kind) }, `talk.unreadable:${id}`)
      return
    }
    for (const line of lines) {
      addLine(tx, line)
    }
    if (typeof row.done_at === 'number') {
      closeCard(tx, String(row.id), row.done_at)
    }
  }
}

/** The lines of ours an open waiting asked with: an «ok» after one of them is an answer. */
export const WAITING_ASKS: PulseSource = {
  name: 'waiting_asks',
  from: 'waitings t',
  columns: 't.id, t.source_ref, t.sent_ts, t.resolved_at',
  where: "t.direction = 'on-them' AND t.source_ref IS NOT NULL",
  changedSince: "t.status = 'open' OR t.created_at >= :since OR t.resolved_at >= :since",
  apply: (row, tx) => {
    const ref = parseSlackMessageRef(text(row.source_ref))
    if (ref) {
      tx.db
        .prepare('INSERT OR REPLACE INTO talks_ask VALUES (?, ?, ?, ?)')
        .run(row.id!, ref.channel, text(row.sent_ts) ?? ref.ts, row.resolved_at ?? null)
    }
  }
}
