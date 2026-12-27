import { HQ_JOURNAL_ALL_ROOMS } from '../../../shared/hq-journal'
import { HQ_ROUTING_KIND, HQ_ROUTING_SOURCE } from '../../../shared/hq-routing'
import { hqRouterRefs } from '../../../shared/hq-router-refs'
import type { PulseCore } from './pulse-core'
import { QUESTION_ROOM } from './pulse-headquarters-address'
import { optionalText, text } from './pulse-row-fields'
import { ledgerRuleOf } from './pulse-ledger-feed'
import { toSession } from './pulse-sessions'
import { supervisorSuccessor } from './pulse-chat-supervision'

type RoomFilter = { room: string; projects: readonly string[] }

export function routerRoomReads(core: () => PulseCore) {
  return {
    placeProjects: (channel: string, thread: string, author: string | null) => {
      const store = core()
      const key = `slack:${channel}:${thread}`
      const owned = store.db
        .prepare("SELECT project FROM conversations WHERE key=? AND project_how='owner'")
        .get(key)
      const dm =
        channel.startsWith('D') && author
          ? store.db.prepare('SELECT project FROM ledger_rules WHERE place=?').get(`dm:${author}`)
          : null
      return [owned?.project, dm?.project, ledgerRuleOf(store, key)].filter(
        (v): v is string => typeof v === 'string' && !!v
      )
    },
    roomSessions: (
      room: string,
      since: number,
      focus?: { tasks: string[]; projects: string[] }
    ) => {
      const db = core().db
      const active =
        "SELECT s.* FROM sessions s WHERE s.workspace=? AND s.closed_at IS NULL AND s.state<>'closed'"
      if (focus?.tasks.length) {
        return db
          .prepare(`${active} AND (
          EXISTS(SELECT 1 FROM json_each(?) WHERE instr(upper(s.task_ref),value)>0) OR
          (s.project COLLATE NOCASE IN (SELECT value FROM json_each(?)) AND
            EXISTS(SELECT 1 FROM chat_roles r WHERE r.session_id=s.session_id AND r.role='lead')))
          ORDER BY s.last_activity_at DESC`)
          .all(room, JSON.stringify(focus.tasks), JSON.stringify(focus.projects))
          .map(toSession)
      }
      if (focus?.projects.length) {
        return db
          .prepare(`${active} AND s.project COLLATE NOCASE IN (SELECT value FROM json_each(?))
          AND s.last_activity_at>=? ORDER BY s.last_activity_at DESC LIMIT 500`)
          .all(room, JSON.stringify(focus.projects), since)
          .map(toSession)
      }
      return db
        .prepare(`${active} AND s.last_activity_at>=? ORDER BY s.last_activity_at DESC LIMIT 500`)
        .all(room, since)
        .map(toSession)
    },

    roomReports: ({ room, projects }: RoomFilter, since: number, chats: readonly string[]) =>
      core()
        .db.prepare(`SELECT session_id,title FROM journal WHERE workspace=? AND kind='chat.report'
        AND session_id IN (SELECT value FROM json_each(?)) AND at>=?
        AND (project IS NULL OR project COLLATE NOCASE IN (SELECT value FROM json_each(?)))
        ORDER BY at DESC LIMIT 300`)
        .all(room, JSON.stringify(chats), since, JSON.stringify(projects))
        .map((row) => ({ sessionId: text(row, 'session_id'), title: text(row, 'title') })),

    serviceChat: (id: string) =>
      !!core()
        .db.prepare('SELECT 1 FROM journal WHERE kind=? AND session_id=? AND source=? LIMIT 1')
        .get(HQ_ROUTING_KIND.action, id, HQ_ROUTING_SOURCE),

    roomTaskWaitings: ({ room, projects }: RoomFilter) =>
      core()
        .db.prepare(`SELECT w.title,w.source_ref,w.agent_session_id
        FROM waitings w JOIN sessions s ON s.session_id=w.agent_session_id
        LEFT JOIN hq_questions q ON q.question=w.id
        WHERE w.status='open' AND w.direction='on-them' AND s.workspace=?
          AND (q.room IS NULL OR ${QUESTION_ROOM}=?) AND s.closed_at IS NULL AND s.state<>'closed'
          AND s.project COLLATE NOCASE IN (SELECT value FROM json_each(?))
          AND (w.project IS NULL OR w.project COLLATE NOCASE=s.project)
        ORDER BY w.created_at DESC`)
        .all(room, room, JSON.stringify(projects))
        .map((row) => ({
          title: text(row, 'title'),
          sourceRef: optionalText(row, 'source_ref'),
          agentSessionId: text(row, 'agent_session_id'),
          status: 'open' as const
        })),
    roomWaitings: ({ room, projects }: RoomFilter, user: string | null, now: number) => {
      const store = core()
      // HQ can file a question for a project. Only ticket numbers, never its prose, cross that boundary.
      return store.db
        .prepare(`SELECT w.title,w.project,w.source_ref,w.sent_ts,w.agent_session_id,s.workspace,w.created_at,
          p.slack_user_id=? AND w.direction='on-them' AS mine
        FROM waitings w LEFT JOIN people p ON p.id=w.person_id
        LEFT JOIN sessions s ON s.session_id=w.agent_session_id
        LEFT JOIN hq_questions q ON q.question=w.id
        WHERE w.status='open' AND w.created_at<=?
          AND w.project COLLATE NOCASE IN (SELECT value FROM json_each(?))
          AND (s.workspace IS NULL OR s.workspace IN (?,?))
          AND (q.room IS NULL OR ${QUESTION_ROOM} IN (?,?)) ORDER BY w.created_at DESC`)
        .all(
          user,
          now,
          JSON.stringify(projects),
          room,
          HQ_JOURNAL_ALL_ROOMS,
          room,
          HQ_JOURNAL_ALL_ROOMS
        )
        .map((row) => {
          const id = optionalText(row, 'agent_session_id')
          const title = text(row, 'title')
          const chat =
            id && row.mine === 1 && row.workspace === room ? supervisorSuccessor(store, id) : null
          return {
            project: text(row, 'project'),
            tasks: hqRouterRefs([title, row.source_ref].join('\n')).tasks,
            chat,
            title: chat ? title : null,
            asked: chat
              ? { ref: optionalText(row, 'source_ref'), ts: optionalText(row, 'sent_ts') }
              : null
          }
        })
    },
    roomMessages: (
      { room, projects }: RoomFilter,
      channel: string,
      user: string,
      before: number,
      chats: readonly string[]
    ) =>
      core()
        .db.prepare(`SELECT m.text,m.at,m.direction,c.session_id
          FROM conversations c JOIN conversation_messages m ON m.conversation_id=c.id
          JOIN sessions s ON s.session_id=c.session_id
          WHERE c.key LIKE ? AND s.workspace=? AND c.session_id IN (SELECT value FROM json_each(?))
          AND (c.project IS NULL OR c.project COLLATE NOCASE IN (SELECT value FROM json_each(?)))
          AND (m.session_id IS NULL OR m.session_id=c.session_id)
          AND (m.direction='out' OR (m.direction='in' AND m.author_id=?))
          AND m.at>=? AND m.at<? ORDER BY m.at DESC LIMIT 80`)
        .all(
          `slack:${channel}:%`,
          room,
          JSON.stringify(chats),
          JSON.stringify(projects),
          user,
          before - 14 * 86400000,
          before
        )
        .map((row) => ({
          chat: text(row, 'session_id'),
          at: Number(row.at),
          text: text(row, 'text'),
          out: row.direction === 'out'
        })),
    roomHistory: (room: string, channel: string, user: string, now: number) => {
      const store = core()
      return store.db
        .prepare(`SELECT c.session_id,MAX(m.at) AS at FROM conversations c
        JOIN conversation_messages m ON m.conversation_id=c.id JOIN sessions s ON s.session_id=c.session_id
        WHERE m.direction='in' AND m.author_id=? AND m.at<=? AND s.workspace=? AND c.key LIKE ?
        GROUP BY c.session_id ORDER BY at DESC LIMIT 20`)
        .all(user, now, room, `slack:${channel}:%`)
        .flatMap((row) => supervisorSuccessor(store, text(row, 'session_id')) ?? [])
    }
  }
}
