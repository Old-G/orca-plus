import type { PulseSource } from '../../read-orca/pulse-source'
import type { OgeRow, OgeTx } from '../../store/oge-tx'

export type OwnerWait = {
  kind: 'card' | 'question' | 'wait'
  title: string
  /** A plan's id, or the chat's own when no plan stands behind it. */
  work: string | null
  workTitle: string | null
  chat: string | null
  since: number
  due: number | null
  /** The record in Orca+ this line stands on. */
  source: string
  url: string | null
  /** Other records that ask the same. */
  also: string[]
}

/** Chats and jobs that asked the owner. Cards and waits have their own rows, so their echoes stay out. */
export const QUESTION_SOURCE: PulseSource = {
  name: 'proof_question',
  from: 'journal t',
  columns: 't.id, t.title, t.session_id, t.at, t.needs, t.status',
  // Why all of them on every pass: an answered question changes its status and keeps its time. They are few.
  where:
    "t.needs >= 'owner:' AND t.needs < 'owner;' AND t.kind NOT IN ('approve.request', 'waiting.open')",
  apply: (row, tx) => {
    tx.db
      .prepare(
        `INSERT INTO proof_question VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET
           title = excluded.title, chat = excluded.chat, status = excluded.status
         WHERE status IS NOT excluded.status OR title IS NOT excluded.title OR chat IS NOT excluded.chat`
      )
      .run(
        row.id ?? null,
        row.title ?? null,
        row.session_id ?? null,
        row.at ?? null,
        row.status ?? null
      )
  }
}

const NAMED = /\b[A-Z]{2,}-\d+\b|(?<![\p{L}\p{N}])[!#]\d+\b/gu
const namesOf = (title: string): Set<string> => new Set(title.match(NAMED) ?? [])
/** Numbers move while the ask stays: «2 held messages», «3 held messages». */
const wordsOf = (title: string): string =>
  title.toLowerCase().replace(/\d+/g, '0').replace(/\s+/g, ' ').trim()

/** The same chat asks for the same thing. Two records of one kind need the same words: two cards that
 *  name one task are two yeses. */
function asksTheSame(a: OwnerWait, b: OwnerWait): boolean {
  if (a.chat === null || a.chat !== b.chat) {
    return false
  }
  if (wordsOf(a.title) === wordsOf(b.title)) {
    return a.kind !== 'card' || b.kind !== 'card'
  }
  const names = namesOf(b.title)
  return a.kind !== b.kind && [...namesOf(a.title)].some((name) => names.has(name))
}

const LETTERS: Record<string, string> = Object.fromEntries(
  [
    ...'\u0430\u0431\u0432\u0433\u0434\u0435\u0451\u0437\u0438\u0439\u043a\u043b\u043c\u043d\u043e\u043f\u0440\u0441\u0442\u0443\u0444\u044b'
  ].map((letter, at) => [letter, 'abvgdeeziiklmnoprstufy'[at]!])
)
const firstName = (name: string): string =>
  [...(/^\p{L}+/u.exec(name.trim().toLowerCase())?.[0] ?? '')]
    .map((letter) => LETTERS[letter] ?? letter)
    .join('')

/** The owner is whoever our messages leave as. Orca+ also keeps a bare first name as a person of its own. */
function ownerIds(tx: OgeTx): Set<string> {
  const owners = tx.all(
    "SELECT id, name FROM person WHERE id IN (SELECT person_id FROM message WHERE direction = 'out')"
  )
  const names = new Set(owners.map((row) => firstName(String(row.name))))
  const nameless = tx
    .all('SELECT id, name FROM person WHERE slack_user_id IS NULL AND clickup_user_id IS NULL')
    .filter((row) => names.has(firstName(String(row.name))))
  return new Set([...owners, ...nameless].map((row) => String(row.id)))
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null

function item(kind: OwnerWait['kind'], table: string, row: OgeRow, title: string): OwnerWait {
  return {
    kind,
    title,
    work: text(row.work_id),
    workTitle: text(row.work_title),
    chat: text(row.chat_id),
    since: Number(row.since),
    due: typeof row.due_at === 'number' ? row.due_at : null,
    source: `${table}/${row.id}`,
    url: text(row.source_url),
    also: []
  }
}

/** Everything that waits for the owner, once: cards first, then questions, then waits; the oldest on top. */
export function ownerWaits(tx: OgeTx): OwnerWait[] {
  const owners = JSON.stringify([...ownerIds(tx)])
  const cards = tx
    .all(
      `SELECT a.*, a.created_at AS since, w.title AS work_title FROM approval a LEFT JOIN work w ON w.id = a.work_id
       WHERE a.kind = 'send' AND a.status = 'pending' ORDER BY a.created_at, a.id`
    )
    .map((row) => {
      const what = [text(row.channel), text(row.operation), text(row.target)].filter(Boolean)
      const body = text(row.body)?.split('\n')[0]?.slice(0, 200)
      return item('card', 'drafts', row, [what.join(' · '), body].filter(Boolean).join(': '))
    })
  const questions = tx
    .all(
      `SELECT q.id, q.title, q.chat AS chat_id, q.at AS since, c.work_id, w.title AS work_title
       FROM proof_question q LEFT JOIN chat c ON c.id = q.chat LEFT JOIN work w ON w.id = c.work_id
       WHERE q.status = 'open' ORDER BY q.at, q.id`
    )
    .map((row) => item('question', 'journal', row, String(row.title)))
  const waits = tx
    .all(
      `SELECT t.*, t.created_at AS since, w.title AS work_title FROM wait t LEFT JOIN work w ON w.id = t.work_id
       WHERE t.status = 'open' AND (t.direction = 'on-me' OR t.person_id IN (SELECT value FROM json_each(?)))
       ORDER BY t.created_at, t.id`,
      owners
    )
    .map((row) => item('wait', 'waitings', row, String(row.title)))
  const list: OwnerWait[] = []
  for (const next of [...cards, ...questions, ...waits]) {
    const same = list.find((known) => asksTheSame(known, next))
    if (same) {
      same.also.push(next.source)
    } else {
      list.push(next)
    }
  }
  return list
}
