import type { OgeMigration } from '../../kernel/part'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { lineKind, pickTalk, TALK_GAP_MS, type TalkLine, type TalkLineKind } from './talk-rule'

export const TALK_MIGRATIONS: readonly OgeMigration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE talks_line (
  channel TEXT NOT NULL, ts TEXT NOT NULL, message_id TEXT NOT NULL UNIQUE, talk_id TEXT NOT NULL,
  author TEXT NOT NULL, author_name TEXT, root TEXT, at INTEGER NOT NULL, text TEXT NOT NULL,
  attached INTEGER NOT NULL, url TEXT, kind TEXT NOT NULL CHECK (kind IN ('ask', 'said', 'quiet')),
  card_at INTEGER NOT NULL, done_at INTEGER, PRIMARY KEY (channel, ts)) WITHOUT ROWID;
CREATE INDEX talks_line_by_talk ON talks_line(talk_id, at);
CREATE INDEX talks_line_by_author ON talks_line(channel, author, at);`
  }
]

export type IncomingLine = TalkLine & {
  author: string
  authorName: string | null
  url: string | null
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
       AND direction = 'out' AND at < ? ORDER BY at DESC LIMIT 50`,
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

/** Puts one incoming line on its card. The same line again changes only what is new about it. */
export function addLine(tx: OgeTx, line: IncomingLine): string {
  const known = tx.all(
    'SELECT * FROM talks_line WHERE channel = ? AND ts = ?',
    line.channel,
    line.ts
  )[0]
  if (known) {
    updateLine(tx, known, line)
    return String(known.talk_id)
  }
  const key = `slack:${line.channel}:${line.root ?? line.ts}`
  const messageId = `${key}#${line.ts}`
  if (!tx.get('message', messageId)) {
    const person = tx.all('SELECT id FROM person WHERE slack_user_id = ?', line.author)[0]
    tx.put('message', messageId, {
      direction: 'in',
      channel: 'slack',
      conversation_key: key,
      thread_ref: line.root ?? line.ts,
      author_ref: line.author,
      person_id: person ? String(person.id) : null,
      body: line.text,
      url: line.url,
      external_id: line.ts,
      status: 'received',
      at: line.at
    })
  }
  const joined = pickTalk(nearTalks(tx, line), line)
  const id = joined?.id ?? `talk:${line.channel}:${line.ts}`
  const kind = lineKind(line, ourLines(tx, line.channel, line.at))
  tx.db
    .prepare('INSERT INTO talks_line VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(
      line.channel,
      line.ts,
      messageId,
      id,
      line.author,
      line.authorName,
      line.root,
      line.at,
      line.text,
      line.attached,
      line.url,
      kind,
      line.cardAt,
      line.doneAt
    )
  tx.event(joined ? 'talk.grew' : 'talk.started', 'talk', id, { messageId, kind })
  return id
}

function updateLine(tx: OgeTx, known: OgeRow, line: IncomingLine): void {
  // Why: a message may sit on two cards; only the later one speaks for it, or they would take turns.
  if (line.cardAt < Number(known.card_at)) {
    return
  }
  const said = line.text !== known.text || line.attached !== known.attached
  const done = line.doneAt !== known.done_at
  if (!said && !done && line.cardAt === known.card_at) {
    return
  }
  const kind = said ? lineKind(line, ourLines(tx, line.channel, line.at)) : String(known.kind)
  tx.db
    .prepare(
      `UPDATE talks_line SET text = ?, attached = ?, kind = ?, card_at = ?, done_at = ?
       WHERE channel = ? AND ts = ?`
    )
    .run(line.text, line.attached, kind, line.cardAt, line.doneAt, line.channel, line.ts)
  const messageId = String(known.message_id)
  if (said) {
    tx.put('message', messageId, { body: line.text })
  }
  if (said || done) {
    tx.event('talk.changed', 'talk', String(known.talk_id), { messageId, kind, done: line.doneAt })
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

/** The card a message is on; null when it came from somewhere talks are not folded. */
export function talkOfMessage(tx: OgeTx, messageId: string): TalkCard | null {
  const row = tx.all('SELECT talk_id FROM talks_line WHERE message_id = ?', messageId)[0]
  return row ? readTalk(tx, String(row.talk_id)) : null
}
