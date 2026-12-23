import type { PulseSource } from '../../read-orca/pulse-source'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { addLine, type IncomingLine } from './talk-store'

type Json = Record<string, unknown>
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)
const size = (value: unknown): number => (Array.isArray(value) ? value.length : 0)
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null

const SLACK_CHANNEL = /^[CDG][A-Z0-9]+$/
const SLACK_LINK = /\/archives\/([CDG][A-Z0-9]+)\/p(\d+)(\d{6})(?:\?(?:.*&)?thread_ts=([\d.]+))?/

type Line = Omit<IncomingLine, 'cardAt' | 'doneAt'>

/** A request card; the lines Orca+ already joined come apart again, one per message. */
function intakeLines(card: Json): Line[] | null {
  const channel = text(card.channel)
  const ts = text(card.ts)
  const said = typeof card.text === 'string' ? card.text : null
  if (!channel || !ts || said === null || typeof card.at !== 'number') {
    return null
  }
  if (!SLACK_CHANNEL.test(channel)) {
    return []
  }
  const threadTs = text(card.threadTs)
  const common = {
    channel,
    author: text(card.authorSlackId) ?? text(card.author) ?? '',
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
  const parts = Array.isArray(card.dmParts) ? card.dmParts.filter(isObject) : []
  if (!parts.length) {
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

/** An answer to a question of ours: Orca+ shows it on the waiting, never as a request card. */
function replyLines(card: Json, tx: OgeTx): Line[] | null {
  const url = text(card.replyLink)
  if (url && !url.includes('/archives/')) {
    return [] // an answer in ClickUp or GitLab
  }
  const [, channel, seconds, micros, threadTs] = SLACK_LINK.exec(url ?? '') ?? []
  const reply = text(card.reply)
  if (!url || !channel || !reply) {
    return null
  }
  const ts = `${seconds}.${micros}`
  const name = text(card.author) ?? ''
  const known =
    tx.all(
      'SELECT author AS id FROM talks_line WHERE channel = ? AND author_name = ? LIMIT 1',
      channel,
      name
    )[0] ?? tx.all('SELECT slack_user_id AS id FROM person WHERE name = ?', name)[0]
  return [
    {
      channel,
      ts,
      root: !threadTs || threadTs === ts ? null : threadTs,
      at: Math.round(Number(ts) * 1000),
      author: text(known?.id) ?? name,
      authorName: name,
      // Several messages of the answer come as one text, each under the author's name.
      text: `\n${reply}`.replaceAll(`\n${name}: `, '\n').slice(1),
      attached: 0,
      url
    }
  ]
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
  const lines = row.kind === 'hq-waiting-reply' ? replyLines(card, tx) : intakeLines(card)
  const doneAt = row.done_at === null ? null : Number(row.done_at)
  return lines?.map((line) => ({ ...line, cardAt: Number(row.created_at), doneAt })) ?? null
}

/** Slack messages of people as Orca+ carded them: since 02.12 its ledger holds only our own lines. */
export const INBOX_CARDS: PulseSource = {
  name: 'inbox_cards',
  from: 'inbox t',
  // Why the newest row: a card raised again is a second row under the same key, and only it is current.
  columns: `t.id, t.kind, t.ref_id, t.created_at, (SELECT l.done_at FROM inbox l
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
  }
}
