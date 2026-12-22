// Custom build (hq-stopped-line, owner 22.12): the chats that ended and nobody looked at since. Who wrote in
// them is not in this database, so hq-stopped-lines.ts keeps only the ones the owner wrote in.
import type { HqSession } from '../../../shared/hq-journal'
import { readHqFinishedChat } from '../../../shared/hq-chat-history'
import { hqSessionClosed } from '../../../shared/hq-sessions'
import { leadSummaryText } from '../../../shared/agent-session/requests/lead-summary-pin'
import { PULSE_BELL_KIND } from '../../../shared/pulse-bell'
import { reportParentOf } from './pulse-chat-supervision'
import type { PulseCore } from './pulse-core'
import { chainBack } from './pulse-router-graph'
import { liveChatOf, roleOf } from './pulse-router-succession'
import { integer, optionalInteger, optionalText, text } from './pulse-row-fields'
import { getSession } from './pulse-sessions'

/** A chat Orca+ closed is told at once; one that stopped, after the owner had this long to come back. */
const STOPPED_AFTER_MS = 30 * 60_000
const KEPT_MS = 24 * 60 * 60_000
/** Closing a tab reads its notice off within this long; that is not the owner looking. */
const CLOSE_READS_OFF_MS = 4_000
const CLOSE_BEFORE_NOTICE_MS = 5_000
const MAX_CHATS = 64
const TEXT_MAX = 600

export type StoppedChat = {
  session: HqSession
  title: string
  text: string
  /** When the line was due. */
  at: number
  finishedAt: number
  closed: boolean
  /** The chat and those it continues, newest first. */
  chain: string[]
}

export function stoppedChats(core: PulseCore, room: string | null, now: number): StoppedChat[] {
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
  const seen = new Set<string>()
  const stopped: StoppedChat[] = []
  let coordinators: Set<string> | null = null
  for (const row of rows) {
    const finishedAt = integer(row, 'created_at')
    const said = notice.get(text(row, 'id'))
    const chat = said
      ? readHqFinishedChat({
          kind: text(said, 'kind'),
          body: optionalText(said, 'body'),
          refId: optionalText(said, 'ref_id'),
          createdAt: finishedAt
        })
      : null
    if (!chat?.sessionId || seen.has(chat.sessionId)) {
      continue
    }
    seen.add(chat.sessionId)
    const session = getSession(core, chat.sessionId)
    if (!session || (room && session.workspace !== room)) {
      continue
    }
    const over = hqSessionClosed(session)
    const closedAt = over ? closedByOrca(core, session, finishedAt) : null
    const at = closedAt ?? finishedAt + STOPPED_AFTER_MS
    const role = roleOf(core, session.sessionId)
    if (
      at > now ||
      (over ? closedAt === null : session.state !== 'done' && session.state !== 'waiting') ||
      handled(optionalText(row, 'done_action'), optionalInteger(row, 'done_at'), closedAt) ||
      role === 'worker' ||
      role === 'review' ||
      liveChatOf(core, session.sessionId) !== session.sessionId
    ) {
      continue
    }
    coordinators ??= openCoordinators(core)
    if (coordinators.has(session.sessionId)) {
      continue
    }
    stopped.push({
      session,
      title: chat.title ?? session.address ?? session.sessionId,
      text: leadSummaryText(chat.fullMessage ?? chat.lastMessage ?? '').slice(0, TEXT_MAX),
      at,
      finishedAt,
      closed: closedAt !== null,
      chain: workBefore(core, session.sessionId)
    })
  }
  return stopped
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

function handled(action: string | null, doneAt: number | null, closedAt: number | null): boolean {
  if (doneAt === null) {
    return false
  }
  return closedAt === null || action !== 'seen' || doneAt < closedAt - CLOSE_READS_OFF_MS
}

/** The chats an open chat reports to: their work goes on. */
function openCoordinators(core: PulseCore): Set<string> {
  const open = core.db
    .prepare(
      `SELECT s.session_id FROM sessions s WHERE s.state<>'closed' AND s.closed_at IS NULL
         AND (s.session_id IN (SELECT session_id FROM chat_links)
           OR s.session_id IN (SELECT session_id FROM chat_lead_moves)
           OR s.parent_session_id IS NOT NULL)`
    )
    .all()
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
