import type { OgeMigration } from '../../kernel/part'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { asks } from './ask-words'
import { isService, placeKey } from './service-card'
import {
  lineKind,
  pickTalk,
  samePlace,
  TALK_GAP_MS,
  type TalkLine,
  type TalkLineKind
} from './talk-rule'

export const TALK_MIGRATIONS: readonly OgeMigration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE talks_line (
  message_id TEXT PRIMARY KEY, channel TEXT NOT NULL, ts TEXT NOT NULL, talk_id TEXT NOT NULL,
  author TEXT NOT NULL, author_name TEXT, root TEXT, at INTEGER NOT NULL, text TEXT NOT NULL,
  attached INTEGER NOT NULL, url TEXT, kind TEXT NOT NULL CHECK (kind IN ('ask', 'said', 'quiet')),
  card TEXT NOT NULL, card_at INTEGER NOT NULL, done_at INTEGER) WITHOUT ROWID;
CREATE INDEX talks_line_by_card ON talks_line(card);
CREATE INDEX talks_line_by_talk ON talks_line(talk_id, at);
CREATE INDEX talks_line_by_author ON talks_line(channel, author, at);
CREATE TABLE talks_ask (
  wait_id TEXT PRIMARY KEY, channel TEXT NOT NULL, ts TEXT NOT NULL, until INTEGER) WITHOUT ROWID;
CREATE INDEX talks_ask_by_channel ON talks_ask(channel);`
  }
]

export type IncomingLine = TalkLine & {
  /** Set when the text is not that of the message at `ts`: several messages in one, or a reaction. Such a
   *  line has a record of its own under this name and never speaks for the message. */
  summary: string | null
  /** It answers a question we wait on, so it is never courtesy. */
  answer: boolean
  /** Whose talk it is; `authorId` only when Slack named the author of these very words. */
  author: string
  authorId: string | null
  authorName: string | null
  url: string | null
  /** The other id Orca+ files the same ClickUp task under. */
  sameTask?: string | null
  /** The inbox row it came on. */
  card: string
  /** When Orca+ made the card it came on, and when the owner was done with that card. */
  cardAt: number
  doneAt: number | null
}

export type TalkItem = {
  messageId: string
  at: number
  kind: TalkLineKind
  text: string
  url: string | null
  doneAt: number | null
}
/** One conversation as one card. */
export type TalkCard = {
  id: string
  channel: string
  author: string
  items: TalkItem[]
  /** Something on it is worth a card at all. */
  shown: boolean
  /** Something on it is still not dealt with; a line after «done» makes it so again. */
  unread: boolean
}

const toLine = (row: OgeRow): TalkLine => ({
  channel: String(row.channel),
  ts: String(row.ts),
  root: row.root === null ? null : String(row.root),
  at: Number(row.at),
  text: String(row.text),
  attached: Number(row.attached)
})

function ourLines(tx: OgeTx, channel: string, before: number) {
  return tx
    .all(
      `SELECT external_id, thread_ref, body, at FROM message WHERE conversation_key >= ? AND conversation_key < ?
       AND direction = 'out' AND external_id IS NOT NULL AND at < ? ORDER BY at DESC LIMIT 50`,
      `slack:${channel}:`,
      `slack:${channel};`,
      before
    )
    .map((row) => ({
      ts: String(row.external_id),
      at: Number(row.at),
      root: row.thread_ref === row.external_id ? null : String(row.thread_ref),
      text: String(row.body ?? '')
    }))
}

function nearTalks(tx: OgeTx, line: IncomingLine): { id: string; lines: TalkLine[] }[] {
  const ids = tx.all(
    'SELECT DISTINCT talk_id FROM talks_line WHERE channel = ? AND author = ? AND at BETWEEN ? AND ?',
    line.channel,
    line.author,
    line.at - TALK_GAP_MS,
    line.at + TALK_GAP_MS
  )
  return ids.map(({ talk_id: id }) => ({
    id: String(id),
    lines: tx.all('SELECT * FROM talks_line WHERE talk_id = ? ORDER BY at', String(id)).map(toLine)
  }))
}

/** The card of the same MR the owner still had before him when this one came, whoever wrote on it. Never by
 *  time: a request put on a card he is done with is not seen. Comments of one task are rarely one matter. */
function openTalk(tx: OgeTx, line: IncomingLine): string | null {
  if (line.channel !== 'gitlab' || line.root === null) {
    return null
  }
  const open = tx.all(
    `SELECT talk_id FROM talks_line WHERE channel = ? AND root = ? AND (done_at IS NULL OR done_at > ?)
     AND card_at < ? ORDER BY card_at, message_id LIMIT 1`,
    line.channel,
    line.root,
    line.cardAt,
    line.doneAt ?? Number.MAX_SAFE_INTEGER
  )[0]
  return open ? String(open.talk_id) : null
}

const talkFor = (tx: OgeTx, line: IncomingLine): string | null =>
  isService(line.channel) ? openTalk(tx, line) : (pickTalk(nearTalks(tx, line), line)?.id ?? null)

function kindOf(tx: OgeTx, line: IncomingLine): TalkLineKind {
  if (isService(line.channel)) {
    // Never quiet: what we wrote there is not known well enough to call an «ok» courtesy.
    return line.attached > 0 || asks(line.text) ? 'ask' : 'said'
  }
  const asked = tx.all(
    'SELECT ts FROM talks_ask WHERE channel = ? AND (until IS NULL OR until > ?)',
    line.channel,
    line.at
  )
  const kind = lineKind(
    line,
    ourLines(tx, line.channel, line.at),
    new Set(asked.map((row) => `${line.channel}|${row.ts}`))
  )
  return kind === 'quiet' && line.answer ? 'said' : kind
}

export const lineMessageId = (line: Omit<IncomingLine, 'card' | 'cardAt' | 'doneAt'>): string =>
  // Why no `ts` for a summary: a growing answer moves to its newest message and is still the same line.
  line.summary ? `slack:${line.channel}#${line.summary}` : `${placeKey(line)}#${line.ts}`

function personOf(tx: OgeTx, slackId: string | null): string | null {
  const person = tx.all('SELECT id FROM person WHERE slack_user_id = ?', slackId)[0]
  return person ? String(person.id) : null
}

/** Orca+ keeps the letters of one task under two keys; the link lets a reader see both. */
function linkTask(tx: OgeTx, { channel, root, sameTask, cardAt }: IncomingLine): void {
  if (root && sameTask && sameTask !== root) {
    const [from, to] = [`${channel}:${root}`, `${channel}:${sameTask}`]
    tx.setLinks(`talks:same:${from}`, [
      {
        from: { type: 'thread', id: from },
        rel: 'belongs_to',
        to: { type: 'thread', id: to },
        at: cardAt
      }
    ])
  }
}

/** Puts one incoming line on its card. The same line again changes only what is new about it. */
export function addLine(tx: OgeTx, line: IncomingLine): string {
  const messageId = lineMessageId(line)
  linkTask(tx, line)
  const known = tx.all('SELECT * FROM talks_line WHERE message_id = ?', messageId)[0]
  if (known) {
    updateLine(tx, known, line)
    return String(known.talk_id)
  }
  if (!tx.get('message', messageId)) {
    tx.put('message', messageId, {
      direction: 'in',
      channel: isService(line.channel) ? line.channel : 'slack',
      conversation_key: placeKey(line),
      thread_ref: isService(line.channel) ? null : (line.root ?? line.ts),
      author_ref: line.authorId,
      person_id: personOf(tx, line.authorId),
      body: line.text,
      url: line.url,
      external_id: line.summary ? null : line.ts,
      status: 'received',
      at: line.at
    })
  }
  const joined = talkFor(tx, line)
  const id = joined ?? `talk:${line.channel}:${line.summary ?? line.ts}`
  const kind = kindOf(tx, line)
  tx.db
    .prepare('INSERT INTO talks_line VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(
      messageId,
      line.channel,
      line.ts,
      id,
      line.author,
      line.authorName,
      line.root,
      line.at,
      line.text,
      line.attached,
      line.url,
      kind,
      line.card,
      line.cardAt,
      line.doneAt
    )
  tx.event(joined ? 'talk.grew' : 'talk.started', 'talk', id, { messageId, kind })
  return id
}

function updateLine(tx: OgeTx, known: OgeRow, line: IncomingLine): void {
  // Why: a message may sit on two cards; only the later one speaks for it, or they would take turns.
  const knownAt = Number(known.card_at)
  if (line.cardAt < knownAt || (line.cardAt === knownAt && line.card < String(known.card))) {
    return
  }
  const messageId = String(known.message_id)
  // A summary is its own record: the newest answer brings its own author, place and link.
  const moved =
    line.summary !== null &&
    tx.put('message', messageId, {
      conversation_key: placeKey(line),
      thread_ref: line.root ?? line.ts,
      author_ref: line.authorId,
      person_id: personOf(tx, line.authorId),
      body: line.text,
      url: line.url,
      at: line.at
    })
  const said = line.text !== known.text || line.attached !== known.attached
  const done = line.doneAt !== known.done_at
  const from =
    line.url !== known.url || line.author !== known.author || line.authorName !== known.author_name
  if (!said && !done && !moved && !from && line.cardAt === knownAt && line.card === known.card) {
    return
  }
  const kind = said ? kindOf(tx, line) : String(known.kind)
  tx.db
    .prepare(
      `UPDATE talks_line SET ts = ?, root = ?, author = ?, author_name = ?, url = ?, text = ?, attached = ?,
       kind = ?, at = ?, card = ?, card_at = ?, done_at = ? WHERE message_id = ?`
    )
    .run(
      line.ts,
      line.root,
      line.author,
      line.authorName,
      line.url,
      line.text,
      line.attached,
      kind,
      line.at,
      line.card,
      line.cardAt,
      line.doneAt,
      messageId
    )
  if (said && line.summary === null) {
    tx.put('message', messageId, { body: line.text })
  }
  if (said || done || moved || from) {
    tx.event('talk.changed', 'talk', String(known.talk_id), { messageId, kind, done: line.doneAt })
  }
}

/** A card dealt with closes every line it ever held, also those it no longer names; a line a later card
 *  took over is that card's. */
export function closeCard(tx: OgeTx, card: string, doneAt: number): void {
  for (const row of tx.all('SELECT * FROM talks_line WHERE card = ? AND done_at IS NULL', card)) {
    const messageId = String(row.message_id)
    tx.db.prepare('UPDATE talks_line SET done_at = ? WHERE message_id = ?').run(doneAt, messageId)
    tx.event('talk.changed', 'talk', String(row.talk_id), {
      messageId,
      kind: row.kind,
      done: doneAt
    })
  }
}

/** The card of one talk, every line of it a separate item in the order it was written. */
export function readTalk(tx: OgeTx, id: string): TalkCard | null {
  const rows = tx.all('SELECT * FROM talks_line WHERE talk_id = ? ORDER BY at, ts', id)
  if (!rows.length) {
    return null
  }
  const items = rows.map((row) => ({
    messageId: String(row.message_id),
    at: Number(row.at),
    kind: row.kind as TalkLineKind,
    text: String(row.text),
    url: row.url === null ? null : String(row.url),
    doneAt: row.done_at === null ? null : Number(row.done_at)
  }))
  const loud = items.filter((item) => item.kind !== 'quiet')
  return {
    id,
    channel: String(rows[0]!.channel),
    author: String(rows[0]!.author),
    items,
    shown: loud.length > 0,
    unread: loud.some((item) => item.doneAt === null)
  }
}

/** The card a message is on, with the items of its own place: a link or a task named in another thread of the
 *  card says nothing about it. Null when it came from somewhere talks are not folded. */
export function talkOfMessage(tx: OgeTx, messageId: string): TalkCard | null {
  const row = tx.all('SELECT * FROM talks_line WHERE message_id = ?', messageId)[0]
  const card = row ? readTalk(tx, String(row.talk_id)) : null
  if (!card) {
    return null
  }
  const line = toLine(row!)
  const near = tx
    .all('SELECT * FROM talks_line WHERE talk_id = ?', card.id)
    .filter((one) => one.message_id === messageId || samePlace(toLine(one), line))
    .map((one) => String(one.message_id))
  return { ...card, items: card.items.filter((item) => near.includes(item.messageId)) }
}
