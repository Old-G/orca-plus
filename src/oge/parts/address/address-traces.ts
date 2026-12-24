import { hqRouterRefs } from '../../../shared/hq-router-refs'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { talkOfMessage } from '../talks/talk-store'
import { mrsLinked } from '../works/work-sources'
import { threadKeyOf } from '../works/work-threads'

/** By what a chat was found. All are records but `name`, a guess. */
export type TraceKind = 'thread' | 'link' | 'task' | 'mr' | 'sent' | 'channel' | 'name'

export type Trace = {
  kind: TraceKind
  /** The record itself: a message of ours, a choice of the owner, a wait. */
  record: string
  /** Who wrote it, and the chat it was written for when Orca+ or the owner named another one. */
  chat: string
  writtenFor: string | null
  work: string | null
  at: number
  /** The owner chose this chat for the thread: what stood here before no longer counts. */
  choice: boolean
  /** Found by the other id of the task. `DEV-N` does not say its workspace, so it is a guess. */
  otherId?: boolean
}

export type Question = {
  key: string
  at: number
  /** Its own words, and those of the other lines on the same card: «Hi» and the ask are often two. */
  text: string
  around: string
  /** The link to the MR it was written on, for a comment there. */
  ownMr: string | null
}

/** How far back a send of ours still explains a new line in a DM. */
const DM_WINDOW_MS = 72 * 60 * 60 * 1000
const MAX_NAMED = 5

export function questionOf(tx: OgeTx, messageId: string): Question | null {
  const row = tx.get('message', messageId)
  if (!row) {
    return null
  }
  const items = talkOfMessage(tx, messageId)?.items ?? []
  return {
    key: String(row.conversation_key),
    at: Number(row.at),
    text: String(row.body ?? ''),
    around: items
      .filter((item) => item.messageId !== messageId)
      .map((item) => item.text)
      .join('\n'),
    ownMr: row.channel === 'gitlab' && row.url !== null ? String(row.url) : null
  }
}

const threadTraces = (tx: OgeTx, key: string, kind: TraceKind): Trace[] =>
  tx
    .all(
      `SELECT t.*, f.chat AS meant FROM works_trace t LEFT JOIN works_for f ON f.record = t.record
       WHERE t.thread = ? ORDER BY t.at DESC, t.record, t.via`,
      key
    )
    .map((row) => toTrace(row, kind))

const toTrace = (row: OgeRow, kind: TraceKind): Trace => ({
  kind,
  record: String(row.record),
  chat: String(row.chat ?? row.meant),
  writtenFor: row.meant === null || row.meant === row.chat ? null : String(row.meant),
  work: row.work_id === null ? null : String(row.work_id),
  at: Number(row.at),
  choice: row.via === 'choice'
})

export const channelOf = (key: string): string | null =>
  /^slack:([A-Z0-9]+):/.exec(key)?.[1] ?? null

/** The other ids of a ClickUp task, by the approvals that held both. */
const sameTask = (tx: OgeTx, key: string): string[] =>
  tx
    .all(
      `SELECT CASE from_id WHEN ?1 THEN to_id ELSE from_id END AS id FROM link
       WHERE from_type = 'thread' AND to_type = 'thread' AND rel = 'belongs_to' AND ?1 IN (from_id, to_id)`,
      key
    )
    .map(({ id }) => String(id))

/** The keys of one place. Two workspaces may both have a `DEV-N`: an id of more than one task names none. */
function keysOf(tx: OgeTx, key: string): string[] {
  const others = key.startsWith('clickup:') ? sameTask(tx, key) : []
  return others.length === 1 && sameTask(tx, others[0]!).length === 1 ? [key, ...others] : [key]
}

/** The chats that wrote, asked or were chosen in this very thread. */
export const inThread = (tx: OgeTx, { key }: Question): Trace[] =>
  keysOf(tx, key)
    .flatMap((one) =>
      threadTraces(tx, one, 'thread').map((trace) => ({ ...trace, otherId: one !== key }))
    )
    .sort((a, b) => b.at - a.at)

/** The same for the threads the message links to, each on its own. */
export function inLinked(tx: OgeTx, { key, text, around }: Question): Trace[][] {
  const linked = Array.from(`${text}\n${around}`.matchAll(/https?:\/\/[^\s<>|)]+/g), ([url]) =>
    threadKeyOf(url)
  )
  return [...new Set(linked)]
    .filter((one): one is string => one !== null && one !== key && one.startsWith('slack:'))
    .map((one) => threadTraces(tx, one, 'link'))
}

type Named = { text: string; trace: Trace }

/** Our chats that wrote about what the text names, in its own ticket or anywhere else. */
function naming(tx: OgeTx, kind: 'task' | 'mr', name: string, end: RegExp): Named[] {
  return tx
    .all(
      `SELECT m.id AS record, m.body, m.conversation_key, m.at, m.work_id, 'sent' AS via,
         m.chat_id AS chat, f.chat AS meant
       FROM message m LEFT JOIN works_for f ON f.record = m.id
       WHERE m.direction = 'out' AND COALESCE(f.chat, m.chat_id) IS NOT NULL
         AND (instr(m.body, ?1) > 0 OR instr(m.conversation_key, ?1) > 0) ORDER BY m.at DESC, m.id`,
      name
    )
    .map((row) => ({ text: `${row.conversation_key} ${row.body}`, trace: toTrace(row, kind) }))
    .filter(({ text }) => end.test(text))
}

/** The repositories whose MR of this number the text links to; a bare «!77» names none. */
const reposOf = (text: string, mr: string): string[] =>
  mrsLinked(text)
    .filter((one) => one.mr === mr)
    .map(({ repo }) => repo)

/** One number is another MR in every repository: each is a subject of its own. */
function byRepo(named: readonly Named[], mr: string, asked: readonly string[]): Trace[][] {
  const groups = new Map<string, Trace[]>()
  for (const { text, trace } of named) {
    const repos = new Set(reposOf(text, mr))
    for (const repo of repos.size > 0 ? repos : ['']) {
      if (!repo || asked.length === 0 || asked.includes(repo)) {
        groups.set(repo, [...(groups.get(repo) ?? []), trace])
      }
    }
  }
  return [...groups.values()]
}

/** The traces of each task and MR the text names, each on its own. */
export function aboutNamed(tx: OgeTx, text: string): Trace[][] {
  const { tasks, mrs } = hqRouterRefs(text)
  if (tasks.length + mrs.length > MAX_NAMED) {
    return [] // a list of tasks names none
  }
  return [
    ...tasks.map((task) =>
      naming(tx, 'task', task, new RegExp(`${task}(?!\\d)`)).map(({ trace }) => trace)
    ),
    ...mrs.flatMap((mr) =>
      byRepo(
        naming(tx, 'mr', mr, new RegExp(`(?:!|merge_requests/|pull/)${mr}(?!\\d)`)),
        mr,
        reposOf(text, mr)
      )
    )
  ]
}

/** Who linked first in a report to each MR the text names; a bare number may be an MR of several repositories. */
export function makersOfMrs(tx: OgeTx, text: string, before: number): Trace[] {
  const { mrs } = hqRouterRefs(text)
  return (mrs.length > MAX_NAMED ? [] : mrs).flatMap((mr) => {
    const asked = reposOf(text, mr)
    return tx
      .all('SELECT * FROM works_mr WHERE mr = ? AND at < ? ORDER BY at, repo', mr, before)
      .filter(({ repo }) => asked.length === 0 || asked.includes(String(repo)))
      .map((row) => toTrace({ ...row, meant: null, work_id: null, via: 'report' }, 'mr'))
  })
}

/** What our chats lately sent in this DM before the message; a choice in another thread of it is no word of ours. In a channel each top-level message is a place of its own. */
export function sentHere(tx: OgeTx, { key, at }: Question): Trace[] {
  const channel = channelOf(key)
  if (!channel?.startsWith('D')) {
    return []
  }
  return tx
    .all(
      `SELECT t.*, f.chat AS meant FROM works_trace t LEFT JOIN works_for f ON f.record = t.record
       WHERE t.thread >= ?1 AND t.thread < ?2 AND t.at >= ?3 AND t.at < ?4 AND t.via <> 'choice' ORDER BY t.at DESC, t.record, t.via`,
      `slack:${channel}:`,
      `slack:${channel};`,
      at - DM_WINDOW_MS,
      at
    )
    .map((row) => toTrace(row, 'sent'))
}

/** What our chats wrote in any thread of this channel; a DM is no channel of one work. */
export function inChannel(tx: OgeTx, { key, at }: Question): Trace[] {
  const channel = channelOf(key)
  if (!channel || channel.startsWith('D')) {
    return []
  }
  return tx
    .all(
      `SELECT t.*, f.chat AS meant FROM works_trace t LEFT JOIN works_for f ON f.record = t.record
       WHERE t.thread >= ?1 AND t.thread < ?2 AND t.at < ?3 ORDER BY t.at DESC, t.record, t.via`,
      `slack:${channel}:`,
      `slack:${channel};`,
      at
    )
    .map((row) => toTrace(row, 'channel'))
}

/** Every room whose chats were in this channel: that is whose channel it is. */
export function roomsOfChannel(tx: OgeTx, key: string): ReadonlySet<string> {
  const channel = channelOf(key)
  const [from, to] = channel ? [`slack:${channel}:`, `slack:${channel};`] : [key, `${key}\u0000`]
  const works = tx.all(
    'SELECT DISTINCT work_id FROM works_trace WHERE thread >= ? AND thread < ? AND work_id IS NOT NULL',
    from,
    to
  )
  return new Set(works.flatMap((row) => [...roomsOfWork(tx, String(row.work_id))]))
}

/** The rooms a work's chats sit in; the HQ folder (`_all`) is above rooms and is none of them. */
export const roomsOfWork = (tx: OgeTx, work: string): ReadonlySet<string> =>
  new Set(
    tx
      .all(
        `SELECT DISTINCT o.room FROM works_chat c JOIN works_origin o ON o.chat = c.chat
         WHERE c.work_id = ? AND o.room IS NOT NULL AND substr(o.room, 1, 1) <> '_'`,
        work
      )
      .map((row) => String(row.room))
  )
