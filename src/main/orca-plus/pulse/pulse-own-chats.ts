// Custom build (P9): the chats the owner opened himself, as cards of the Progress screen. Read only: who
// opened a chat is decided outside, by its first message (hq-owner-opened).
import type { HqProgressOwnChat, HqProgressWork } from '../../../shared/hq-progress'
import { HQ_PROGRESS_KEEPS_SINCE } from '../../../shared/hq-work-done'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { successorsOf } from './pulse-chat-chain'
import type { PulseCore } from './pulse-core'
import { integer, optionalText, text } from './pulse-row-fields'
import { roleOf } from './pulse-router-succession'

export type ChatStart = { sessionId: string; lastActivityAt: number }

/** Since the boundary: chats that continue no other and that no chat launched, the newest first. */
export function chatStarts(core: PulseCore): ChatStart[] {
  return core.db
    .prepare(
      `SELECT session_id, last_activity_at FROM sessions s
       WHERE opened_at >= ? AND parent_session_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM chat_links l WHERE l.session_id = s.session_id AND l.via = 'launch')
         AND NOT EXISTS (SELECT 1 FROM journal j INDEXED BY journal_by_kind_session
           WHERE j.kind = 'session.handoff' AND j.session_id = s.session_id AND j.ref_id IS NOT NULL)
       ORDER BY opened_at DESC`
    )
    .all(HQ_PROGRESS_KEEPS_SINCE)
    .map((row) => ({
      sessionId: text(row, 'session_id'),
      lastActivityAt: integer(row, 'last_activity_at')
    }))
}

/** Every chat that went on from `first`, forks too. */
function chatsFrom(core: PulseCore, first: string): string[] {
  const chats = new Set([first])
  for (const id of chats) {
    for (const next of successorsOf(core, id)) {
      chats.add(next)
    }
  }
  return [...chats]
}

/** The chats some plan has or had: its Leads, whoever took or recorded a row. */
function planChats(core: PulseCore, works: readonly HqProgressWork[]): Set<string> {
  const rows = core.db
    .prepare(
      `SELECT session_id FROM task_locks UNION SELECT session AS session_id FROM hq_members
       UNION SELECT session_id FROM work_stages WHERE work NOT LIKE 'chat:%' AND session_id IS NOT NULL`
    )
    .all()
  return new Set([
    ...rows.map((row) => text(row, 'session_id')),
    ...works.flatMap(({ leads, chats, tasks }) => [
      ...leads,
      ...chats,
      ...tasks.flatMap(({ sessionId }) => sessionId ?? [])
    ])
  ])
}

export function ownChats(
  core: PulseCore,
  firsts: readonly string[],
  works: readonly HqProgressWork[],
  nameOf: (sessionId: string) => string | null
): HqProgressOwnChat[] {
  if (firsts.length === 0) {
    return []
  }
  const inPlans = planChats(core, works)
  const read = core.db.prepare(
    'SELECT session_id, project, worktree_id, state, last_activity_at FROM sessions WHERE session_id = ?'
  )
  return firsts.map((first) => {
    const chats = chatsFrom(core, first)
    // Why the latest activity: of two chats that went on from one, that is where he left the work.
    const rows = chats
      .map((id) => read.get(id))
      .filter((row) => row !== undefined)
      .toSorted((a, b) => integer(b, 'last_activity_at') - integer(a, 'last_activity_at'))
    const open = rows.filter((row) => text(row, 'state') !== 'closed')
    const byTime = [...open, ...rows].map((row) => text(row, 'session_id'))
    const worktreeId = rows.map((row) => optionalText(row, 'worktree_id')).find(Boolean)
    return {
      first,
      chats,
      last: byTime[0] ?? first,
      title: byTime.map(nameOf).find(Boolean) ?? null,
      project: rows.map((row) => optionalText(row, 'project')).find(Boolean) ?? null,
      repoId: worktreeId ? getRepoIdFromWorktreeId(worktreeId) : null,
      closed: open.length === 0,
      planned: chats.some((id) => inPlans.has(id) || roleOf(core, id) !== null)
    }
  })
}
