// Custom build (hq-stopped-line, owner 22.12): the chats that ended. Who wrote in them and what they said
// is not in this database: hq-stopped-lines.ts keeps the ones the owner wrote in and says when an open one is due.
import type { HqSession } from '../../../shared/hq-journal'
import { readHqFinishedChat, type HqFinishedChat } from '../../../shared/hq-chat-history'
import { hqSessionClosed } from '../../../shared/hq-sessions'
import { leadSummaryBlock } from '../../../shared/agent-session/requests/lead-summary-pin'
import { agentFinishedChatKey, PULSE_BELL_KIND } from '../../../shared/pulse-bell'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { reportParentOf } from './pulse-chat-supervision'
import { successorsOf } from './pulse-chat-chain'
import { appendChatEvent } from './pulse-chat-events'
import type { PulseCore } from './pulse-core'
import { INBOX_GONE_ACTION } from './pulse-inbox'
import { chainBack } from './pulse-router-graph'
import { liveChatOf, roleOf } from './pulse-router-succession'
import { integer, optionalInteger, optionalText, text } from './pulse-row-fields'
import { getSession } from './pulse-sessions'

/** A chat that ended has a line for a day; after that an open one has it only for a check it promised. */
export const KEPT_MS = 24 * 60 * 60_000
/** Closing a tab reads its notice off within this long; that is not the owner looking. */
const CLOSE_READS_OFF_MS = 4_000
const CLOSE_BEFORE_NOTICE_MS = 5_000
const REREAD_MS = 10_000
const MAX_CHATS = 64
/** The notice went because the chat worked on, or finished again. */
const NOT_A_LOOK: readonly (string | null)[] = [INBOX_GONE_ACTION, 'replaced']

export type StoppedChat = {
  session: HqSession
  title: string
  /** What the notice kept of the last answer: 200 characters. hq-stopped-lines.ts reads the rest. */
  text: string
  /** When Orca+ closed it; for an open one, its notice's time. */
  at: number
  /** Its newest notice; 0 for an open tab that never rang one. */
  finishedAt: number
  closed: boolean
  /** When the owner last read an open chat's notice or opened its line; 0 for never. */
  seenAt: number
  /** What the sessions table says of an open chat; its last turn knows better. */
  working: boolean
  /** An open chat reports to it: its work goes on. */
  coordinates: boolean
  worker: boolean
  /** The chat and those it continues, newest first. Why on call: it is most of the walk, and few open
   *  chats are due. */
  chain: () => string[]
}

export function stoppedChats(
  core: PulseCore,
  room: string | null,
  now: number,
  /** The chats with a tab open. Why not every open one: thousands of old chats were never written closed. */
  tabbed: readonly string[] = []
): StoppedChat[] {
  // Why the newest per pane without its text: a day keeps thousands of notices, most of turns gone by.
  const rows = core.db
    .prepare(
      `SELECT id,MAX(created_at) AS created_at,done_at,done_action
         FROM inbox INDEXED BY inbox_by_kind
         WHERE kind='${PULSE_BELL_KIND.agentFinished}' AND created_at>=?
         GROUP BY dedupe_key ORDER BY 2 DESC`
    )
    .all(now - KEPT_MS)
  const notice = core.db.prepare('SELECT kind,body,ref_id FROM inbox WHERE id=?')
  const said = new Map<string, HqFinishedChat>()
  const stopped: StoppedChat[] = []
  let coordinators: Set<string> | null = null
  const add = (
    session: HqSession,
    line: Pick<StoppedChat, 'at' | 'finishedAt' | 'closed' | 'seenAt'>,
    /** A closed chat's line opened since then is done with. */
    since: number
  ): void => {
    const { sessionId } = session
    const role = roleOf(core, sessionId)
    const lineSeen = lineSeenAt(core, sessionId)
    if (
      role === 'review' ||
      (line.closed && (role === 'worker' || lineSeen >= since)) ||
      // Why both: most chats were handed on, and the whole succession costs a hundred times more.
      successorsOf(core, sessionId).length > 0 ||
      liveChatOf(core, sessionId) !== sessionId
    ) {
      return
    }
    coordinators ??= openCoordinators(core, now)
    const coordinates = coordinators.has(sessionId)
    if (line.closed && coordinates) {
      return
    }
    const chat = said.get(sessionId)
    let chain: string[] | null = null
    stopped.push({
      session,
      title: chat?.title ?? session.address ?? sessionId,
      text: leadSummaryBlock(chat?.fullMessage ?? chat?.lastMessage ?? ''),
      ...line,
      seenAt: Math.max(line.seenAt, lineSeen),
      working: session.state !== 'done' && session.state !== 'waiting',
      coordinates,
      worker: role === 'worker',
      chain: () => (chain ??= workBefore(core, sessionId))
    })
  }
  const consider = (row: SqliteRow, only: 'open' | 'closed' | null): void => {
    const finishedAt = integer(row, 'created_at')
    const item = notice.get(text(row, 'id'))
    const chat = item
      ? readHqFinishedChat({
          kind: text(item, 'kind'),
          body: optionalText(item, 'body'),
          refId: optionalText(item, 'ref_id'),
          createdAt: finishedAt
        })
      : null
    if (!chat?.sessionId || said.has(chat.sessionId)) {
      return
    }
    const session = getSession(core, chat.sessionId)
    if (!session || (room && session.workspace !== room)) {
      return
    }
    const over = hqSessionClosed(session)
    // Not told yet: one closed and opened again is met once more among the open tabs.
    if (only && (only === 'closed') !== over) {
      return
    }
    said.set(chat.sessionId, chat)
    const action = optionalText(row, 'done_action')
    const doneAt = optionalInteger(row, 'done_at')
    if (!over) {
      // Whatever became of its notice, an open chat's last answer decides (hq-stopped-lines.ts).
      const seenAt = doneAt !== null && !NOT_A_LOOK.includes(action) ? doneAt : 0
      add(session, { at: finishedAt, finishedAt, closed: false, seenAt }, 0)
      return
    }
    const closedAt = closedByOrca(core, session, finishedAt)
    if (closedAt !== null && !handled(action, doneAt, closedAt)) {
      const workedOn = action === INBOX_GONE_ACTION && doneAt !== null
      const line = { at: closedAt, finishedAt, closed: true, seenAt: 0 }
      add(session, line, workedOn ? doneAt : finishedAt)
    }
  }
  for (const row of rows) {
    consider(row, null)
  }
  // Why apart: the cleanup closes a chat days after its last answer, and an open one can promise a check days
  // ahead, so their notices are not among the day's.
  const lastNotice = core.db.prepare(
    `SELECT id,created_at,done_at,done_action FROM inbox INDEXED BY inbox_by_dedupe
       WHERE dedupe_key>=? AND dedupe_key<? ORDER BY created_at DESC LIMIT 1`
  )
  const older = (sessionIds: readonly string[], only: 'open' | 'closed'): void => {
    for (const sessionId of sessionIds) {
      const key = agentFinishedChatKey(sessionId)
      const row = said.has(sessionId) ? undefined : lastNotice.get(key, `${key}~`)
      if (row) {
        consider(row, only)
      }
    }
  }
  older(closedSince(core, now - KEPT_MS), 'closed')
  older(tabbed, 'open')
  for (const sessionId of tabbed) {
    const session = said.has(sessionId) ? null : getSession(core, sessionId)
    if (session && !hqSessionClosed(session) && (!room || session.workspace === room)) {
      add(session, { at: 0, finishedAt: 0, closed: false, seenAt: 0 }, 0)
    }
  }
  return stopped
}

/** The owner opened the line: it goes, on every screen and after a restart. */
export function markStoppedLineSeen(core: PulseCore, sessionId: string): void {
  const at = core.clock.now()
  appendChatEvent(core, {
    kind: 'line_seen',
    at,
    sessionId,
    dedupe: `line_seen:${sessionId}:${at}`
  })
}

function lineSeenAt(core: PulseCore, sessionId: string): number {
  const row = core.db
    .prepare("SELECT MAX(at) AS at FROM chat_events WHERE session_id=? AND kind='line_seen'")
    .get(sessionId)
  return (row && optionalInteger(row, 'at')) ?? 0
}

/** The chats Orca+ closed by itself since then. */
function closedSince(core: PulseCore, since: number): string[] {
  return core.db
    .prepare(
      `SELECT DISTINCT session_id FROM journal INDEXED BY journal_by_kind_at
         WHERE kind='session.close' AND at>=? AND source='hq-sessions' AND session_id IS NOT NULL`
    )
    .all(since)
    .map((row) => text(row, 'session_id'))
}

/** When Orca+ closed the chat by itself; null for a tab closed by hand, which writes no journal row. */
function closedByOrca(core: PulseCore, session: HqSession, finishedAt: number): number | null {
  const row = core.db
    .prepare(
      `SELECT MAX(at) AS at FROM journal INDEXED BY journal_by_kind_session
         WHERE kind='session.close' AND session_id=? AND source='hq-sessions' AND at>=?`
    )
    .get(session.sessionId, finishedAt - CLOSE_BEFORE_NOTICE_MS)
  return row ? optionalInteger(row, 'at') : null
}

/** Whether the owner is done with a chat that closed. */
function handled(action: string | null, doneAt: number | null, closedAt: number): boolean {
  if (doneAt === null) {
    return false
  }
  // It worked on without another notice; closed after that, it would go in silence.
  if (action === INBOX_GONE_ACTION) {
    return false
  }
  return action !== 'seen' || doneAt < closedAt - CLOSE_READS_OFF_MS
}

/** The chats an open chat reports to: their work goes on. Why only the last day's: thousands of old chats
 *  were never written closed, and asking each for its Lead takes seconds. */
function openCoordinators(core: PulseCore, now: number): Set<string> {
  const open = core.db
    .prepare(
      `SELECT s.session_id FROM sessions s WHERE s.state<>'closed' AND s.closed_at IS NULL AND s.last_activity_at>=?
         AND (s.session_id IN (SELECT session_id FROM chat_links)
           OR s.session_id IN (SELECT session_id FROM chat_lead_moves)
           OR s.parent_session_id IS NOT NULL)`
    )
    .all(now - KEPT_MS)
  return new Set(
    open.flatMap((row) => reportParentOf(core, text(row, 'session_id'))?.sessionId ?? [])
  )
}

/** The chat and every chat whose work came to it: handoffs, and Leads that handed theirs over. */
function workBefore(core: PulseCore, sessionId: string): string[] {
  const handedOver = core.db.prepare(
    `SELECT session_id AS prev FROM journal INDEXED BY journal_by_ref
       WHERE kind='session.plan' AND ref_id=?
         AND dedupe_key='session.plan:lead-handover:'||session_id||':'||ref_id
     UNION SELECT COALESCE(json_extract(detail,'$.fromSession'),json_extract(detail,'$.fromLead'))
       FROM chat_events WHERE kind='lead_handover' AND session_id=?`
  )
  const newestAt = core.db.prepare(
    'SELECT session_id FROM sessions WHERE address=? ORDER BY opened_at DESC LIMIT 1'
  )
  const work = new Set<string>()
  const next = [sessionId]
  for (let from = next.shift(); from && work.size < MAX_CHATS; from = next.shift()) {
    for (const id of chainBack(core, from)) {
      if (work.has(id)) {
        continue
      }
      work.add(id)
      for (const row of handedOver.all(id, id)) {
        const prev = optionalText(row, 'prev')
        if (prev) {
          next.push(prev.includes('/') ? String(newestAt.get(prev)?.session_id ?? prev) : prev)
        }
      }
    }
  }
  return [...work]
}

/** Why apart from the works' snapshot: a line is due by the clock, not by a write. */
export const stoppedWorks = (core: () => PulseCore) => {
  // The feed is read on every write, and this walk is most of its time; a line is due to the minute.
  const kept = new Map<string | null, { at: number; core: PulseCore; chats: StoppedChat[] }>()
  return {
    stopped: (room: string | null, now: number, tabbed?: readonly string[]): StoppedChat[] => {
      const from = core()
      const last = kept.get(room)
      if (last && last.core === from && now >= last.at && now - last.at < REREAD_MS) {
        return last.chats
      }
      const chats = stoppedChats(from, room, now, tabbed)
      kept.set(room, { at: now, core: from, chats })
      return chats
    },
    stoppedSeen: (sessionId: string): void => {
      markStoppedLineSeen(core(), sessionId)
      kept.clear()
    }
  }
}
