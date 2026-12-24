import type { OgeEntity, OgeEvent, OgeLink } from '../../kernel/contract'
import type { OgeRow, OgeTx } from '../../store/oge-tx'
import { linkChoices, linkDecisions } from './work-decisions'
import { chainOf, originOf } from './work-chain'
import { rebuildLeads } from './work-leads'
import { isOwnWork, isWeaker, resolveWork, type FoundWork, type WorkVia } from './work-of-chat'
import { addTrace, threadKeyOf, workOfThread } from './work-threads'

const RECORDS = ['message', 'wait', 'approval'] as const
const LAUNCH_LEVELS = 2

/** The chats whose work may follow from `chat`: its conversation, what it launched and what it leads. */
function followersOf(tx: OgeTx, chat: string, into: Set<string>): void {
  let level = [chat]
  for (let depth = 0; depth <= LAUNCH_LEVELS; depth++) {
    const chain = new Set(level.flatMap((id) => chainOf(tx, id)))
    chain.forEach((id) => into.add(id))
    if (depth < LAUNCH_LEVELS) {
      level = tx
        .all(
          `SELECT chat FROM works_origin WHERE launched_by IN (SELECT value FROM json_each(?1))
           UNION SELECT chat FROM works_move WHERE lead IN (SELECT value FROM json_each(?1))`,
          JSON.stringify([...chain])
        )
        .map((row) => String(row.chat))
    }
  }
}

function readWorks(tx: OgeTx, works: Iterable<string>, chats: Set<string>): void {
  for (const work of works) {
    const before = tx.all(
      'SELECT chat FROM works_lead WHERE work_id = ?1 UNION SELECT chat FROM works_in_plan WHERE work_id = ?1',
      work
    )
    const listed = tx.all(
      'SELECT j.value AS chat FROM works_plan p, json_each(p.chats) j WHERE p.work_id = ?',
      work
    )
    tx.all('DELETE FROM works_in_plan WHERE work_id = ?', work)
    listed.forEach((row) =>
      tx.all('INSERT OR IGNORE INTO works_in_plan VALUES (?, ?)', String(row.chat), work)
    )
    const leads = rebuildLeads(tx, work)
    for (const chat of [...[...before, ...listed].map((row) => String(row.chat)), ...leads]) {
      chats.add(chat)
    }
  }
}

/** Every work whose list of leads may change with a record about `chat`. */
function worksLedBy(tx: OgeTx, chat: string): string[] {
  return tx
    .all(
      `SELECT work_id FROM works_lead WHERE chat = ?1 OR chat IN (SELECT id FROM chat WHERE address =
         (SELECT address FROM chat WHERE id = ?1))`,
      chat
    )
    .map((row) => String(row.work_id))
}

/** The work of a record at its own moment: a chat's later work is not what it wrote this for. */
function workOfRecord(tx: OgeTx, row: OgeRow): FoundWork | null {
  const now = resolveWork(tx, String(row.chat), Number(row.at))
  const same = now.work === row.work_id && now.via === row.found_by
  // Why: Orca+ drops a chat from a plan's card, and what it did there stays done there.
  return same || (row.found_by && isWeaker(now.via, String(row.found_by) as WorkVia)) ? null : now
}

/** Everything `chat` wrote and everything written for its work. */
function placeRecords(tx: OgeTx, chat: string): void {
  for (const table of RECORDS) {
    const at = table === 'message' ? 'r.at' : 'r.created_at'
    const rows = tx.all(
      `SELECT r.id, r.work_id, p.found_by, ${at} AS at, COALESCE(f.chat, r.chat_id) AS chat
       FROM ${table} r LEFT JOIN works_for f ON f.record = r.id LEFT JOIN works_placed p ON p.record = r.id
       WHERE r.chat_id = ?1 OR r.id IN (SELECT record FROM works_for WHERE chat = ?1)`,
      chat
    )
    for (const row of rows) {
      const found = workOfRecord(tx, row)
      if (found) {
        tx.put(table, String(row.id), { work_id: found.work })
        tx.all(
          `INSERT INTO works_placed VALUES (?, ?)
           ON CONFLICT DO UPDATE SET found_by = excluded.found_by`,
          String(row.id),
          found.via
        )
      }
    }
  }
  const traces = tx.all(
    `SELECT t.record, t.via, t.thread, t.at, t.work_id, t.found_by, COALESCE(f.chat, t.chat) AS chat
     FROM works_trace t LEFT JOIN works_for f ON f.record = t.record
     WHERE t.chat = ?1 OR t.record IN (SELECT record FROM works_for WHERE chat = ?1)`,
    chat
  )
  const threads = new Set<string>()
  for (const row of traces) {
    const found = workOfRecord(tx, row)
    if (found) {
      tx.all(
        'UPDATE works_trace SET work_id = ?, found_by = ? WHERE record = ? AND via = ?',
        found.work,
        found.via,
        String(row.record),
        String(row.via)
      )
      threads.add(String(row.thread))
    }
  }
  threads.forEach((thread) => linkThread(tx, thread))
}

function linkThread(tx: OgeTx, thread: string): void {
  const work = workOfThread(tx, thread)
  const known = !isOwnWork(work)
  const link: OgeLink = {
    from: { type: 'thread', id: thread },
    rel: 'belongs_to',
    to: { type: 'work', id: work },
    at: tx.now()
  }
  tx.setLinks(`works:thread:${thread}`, known ? [link] : [])
  // Sent before any chat of ours was seen here.
  const waiting = tx.all(
    "SELECT id, at FROM message WHERE conversation_key = ? AND direction = 'out' AND work_id = ?",
    thread,
    `thread:${thread}`
  )
  for (const row of waiting) {
    tx.put('message', String(row.id), { work_id: workOfThread(tx, thread, Number(row.at)) })
  }
}

export function placeChat(tx: OgeTx, chat: string): void {
  const before = tx.all('SELECT work_id, via FROM works_chat WHERE chat = ?', chat)[0]
  const { work, via } = resolveWork(tx, chat)
  if (before?.work_id !== work || before.via !== via) {
    tx.all(
      `INSERT INTO works_chat VALUES (?, ?, ?)
         ON CONFLICT (chat) DO UPDATE SET work_id = excluded.work_id, via = excluded.via`,
      chat,
      work,
      via
    )
  }
  if (tx.get('chat', chat)) {
    tx.put('chat', chat, { work_id: work })
  }
  const origin = originOf(tx, chat)
  const links: OgeLink[] = []
  if (!isOwnWork(work)) {
    links.push({
      from: { type: 'chat', id: chat },
      rel: 'belongs_to',
      to: { type: 'work', id: work },
      at: origin?.at ?? tx.now()
    })
  }
  if (origin?.continues) {
    links.push({
      from: { type: 'chat', id: chat },
      rel: 'continues',
      to: { type: 'chat', id: origin.continues },
      at: origin.at
    })
  }
  tx.setLinks(`works:chat:${chat}`, links)
  placeRecords(tx, chat)
}

/** A record no chat stands behind goes with its thread, else it is its own work. */
function placeAlone(tx: OgeTx, table: OgeEntity, row: OgeRow, thread: string | null): void {
  const at = Number(row.at ?? row.created_at)
  tx.put(table, String(row.id), {
    work_id: thread ? workOfThread(tx, thread, at) : `${table}:${row.id}`
  })
}

function traceOf(row: OgeRow, table: string): { thread: string; at: number } | null {
  const thread =
    table === 'message'
      ? row.conversation_key === null
        ? null
        : String(row.conversation_key)
      : table === 'wait'
        ? threadKeyOf(row.source_url === null ? null : String(row.source_url))
        : null
  return thread ? { thread, at: Number(row.at ?? row.created_at) } : null
}

const concerns = (event: OgeEvent, column: string): boolean =>
  event.kind.endsWith('.added') || ((event.payload.columns ?? []) as string[]).includes(column)

/** Gives every chat, thread, wait and send of these events its work. */
export function placeWorks(events: readonly OgeEvent[], tx: OgeTx): void {
  const [works, facts, chats, threads] = [0, 0, 0, 0].map(() => new Set<string>())
  const alone: { table: OgeEntity; row: OgeRow; thread: string | null }[] = []
  let decisions = false
  for (const event of events) {
    if (event.actor === tx.actor) {
      continue // what this part wrote itself
    }
    const id = event.entityId
    if (event.kind === 'works.plan') {
      works!.add(id)
    } else if (event.kind === 'works.decision') {
      decisions = true
    } else if (event.kind === 'works.trace') {
      chats!.add(id)
    } else if (event.kind === 'works.for') {
      const row = tx.all('SELECT chat FROM works_for WHERE record = ?', id)[0]
      // Why: what was found before was the work of the chat that wrote it, not the chosen one.
      tx.all('DELETE FROM works_placed WHERE record = ?', id)
      tx.all('UPDATE works_trace SET found_by = NULL WHERE record = ?', id)
      chats!.add(String(row!.chat))
    } else if (event.kind.startsWith('works.')) {
      facts!.add(id)
    } else if (event.entity === 'chat' && concerns(event, 'address')) {
      chats!.add(id)
    } else if (
      RECORDS.some((table) => table === event.entity) &&
      // Why the key too: a letter of ours gets it only once it is sent.
      (concerns(event, 'chat_id') || concerns(event, 'conversation_key'))
    ) {
      const table = event.entity as (typeof RECORDS)[number]
      const row = tx.get(table, id)
      if (!row || (table === 'message' && row.direction !== 'out')) {
        continue
      }
      if (row.kind === 'choice') {
        threads!.add(String(row.target))
      }
      const trace = traceOf(row, table)
      const chosen = tx.all('SELECT chat FROM works_for WHERE record = ?', id)[0]
      if (chosen) {
        chats!.add(String(chosen.chat))
      } else if (row.chat_id === null) {
        alone.push({ table, row, thread: trace?.thread ?? null })
      }
      if (row.chat_id === null) {
        continue
      }
      const chat = String(row.chat_id)
      chats!.add(chat)
      if (trace) {
        addTrace(tx, id, table === 'wait' ? 'wait' : 'sent', { ...trace, chat })
      }
    }
  }
  for (const chat of facts!) {
    worksLedBy(tx, chat).forEach((work) => works!.add(work))
  }
  const moved = new Set(facts)
  readWorks(tx, works!, moved)
  moved.forEach((chat) => followersOf(tx, chat, chats!))
  chats!.forEach((chat) => placeChat(tx, chat))
  alone.forEach(({ table, row, thread }) => placeAlone(tx, table, row, thread))
  threads!.forEach((thread) => linkChoices(tx, thread))
  if (decisions) {
    linkDecisions(tx)
  }
}
