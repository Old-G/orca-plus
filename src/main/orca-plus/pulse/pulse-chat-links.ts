/* eslint-disable max-lines -- Why: the chat links and their lookups live together; split when it next grows */
// Custom build (hq-plus-chat-tree, owner 04.11): which chat started or handed work to which. One parent
// per chat, the first fact wins; a link that would close a loop — the parent already under the child,
// or the two being one chat across a handoff — is not written.
import { boardLeadTitles } from './pulse-board-titles'
import type { BoardLabels } from '../../hq-today/hq-board-labels'
import type {
  HqChatContinuation,
  HqChatLink,
  HqChatLinksResult,
  HqChatLinkVia
} from '../../../shared/hq-chat-links'
import {
  reportParentOf,
  chatCoordinators,
  movedChatsOf,
  recordedChain,
  supervisorSuccessor
} from './pulse-chat-supervision'
import { isHqChatRole, type HqChatRole } from '../../../shared/hq-chat-role'
import {
  handoffsBehind,
  liveSessionOf,
  successorSince,
  uniqueContinuation
} from './pulse-chat-chain'
import {
  leadMoveOf,
  leadsReassignedTo,
  moveChatLead,
  recordLeadHandover,
  withLeadMoves,
  type HqLeadHandoverInput,
  type HqLeadMoveInput
} from './pulse-chat-lead-moves'
import { appendChatEvent } from './pulse-chat-events'
import { chatOpen } from './pulse-router-succession'
import type { PulseCore } from './pulse-core'
import {
  setTaskLock,
  taskLockHolders,
  taskLocks,
  taskLockOf,
  taskRowsOf,
  type PulseTaskLock
} from './pulse-task-locks'
import type { HqTaskKey } from '../../../shared/hq-task-lock'

const MAX_HOPS = 64
const MAX_ROWS = 2000

/** The sessions above `sessionId`: who started it and which chat it continues, all the way up. */
function ancestorsOf(core: PulseCore, sessionId: string): Set<string> {
  const seen = new Set<string>()
  const queue = [sessionId]
  for (let hop = 0; hop < MAX_HOPS && queue.length > 0; hop += 1) {
    const current = queue.shift() as string
    const rows = core.db
      .prepare(
        `SELECT parent_session_id AS up FROM chat_links WHERE session_id = ?
         UNION
         SELECT parent_session_id AS up FROM sessions
           WHERE session_id = ? AND parent_session_id IS NOT NULL`
      )
      .all(current, current)
    for (const row of rows) {
      const up = String(row.up)
      if (!seen.has(up)) {
        seen.add(up)
        queue.push(up)
      }
    }
  }
  return seen
}

/** Records that `parentSessionId` started or handed work to `sessionId`; false when nothing was written. */
export function linkChat(
  core: PulseCore,
  input: {
    sessionId: string
    parentSessionId: string
    via: HqChatLinkVia
    at: number
  }
): boolean {
  const { sessionId, parentSessionId } = input
  if (!sessionId || !parentSessionId || sessionId === parentSessionId) {
    return false
  }
  if (
    ancestorsOf(core, parentSessionId).has(sessionId) ||
    ancestorsOf(core, sessionId).has(parentSessionId)
  ) {
    return false
  }
  const result = core.db
    .prepare(
      'INSERT INTO chat_links (session_id, parent_session_id, via, at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(session_id) DO NOTHING'
    )
    .run(sessionId, parentSessionId, input.via, input.at)
  if (result.changes > 0) {
    appendChatEvent(core, {
      kind: input.via === 'send' ? 'relay' : 'launch',
      at: input.at,
      sessionId,
      otherSessionId: parentSessionId,
      dedupe: `link:${sessionId}`
    })
  }
  return result.changes > 0
}

function storedLinks(core: PulseCore): HqChatLink[] {
  return core.db
    .prepare(
      'SELECT session_id, parent_session_id, via, at FROM chat_links ORDER BY at DESC LIMIT ?'
    )
    .all(MAX_ROWS)
    .map((row) => ({
      sessionId: String(row.session_id),
      parentSessionId: String(row.parent_session_id),
      via: row.via === 'send' ? 'send' : 'launch',
      at: Number(row.at)
    }))
}

/** Every link and handoff step, newest first; the open chats they join can be weeks old. */
export function listChatLinks(
  core: PulseCore,
  leadTitleRoom?: string | null,
  board?: BoardLabels,
  /** Without the journal scan behind the older `send` links. */
  storedOnly = false
): HqChatLinksResult {
  const links = storedLinks(core)
  const continues: HqChatContinuation[] = core.db
    .prepare(
      'SELECT session_id, parent_session_id FROM sessions WHERE parent_session_id IS NOT NULL ' +
        'ORDER BY last_activity_at DESC LIMIT ?'
    )
    .all(MAX_ROWS)
    .map((row) => ({
      sessionId: String(row.session_id),
      fromSessionId: String(row.parent_session_id)
    }))
  const moved = new Set<string>()
  return {
    links: withLeadMoves(core, storedOnly ? links : [...links, ...sentBefore(core, links)], moved),
    continues,
    ...(storedOnly ? { moved: [...moved] } : {}),
    ...(leadTitleRoom !== undefined ? listChatTitles(core, leadTitleRoom, board) : {})
  }
}

/** A room's names alone, without the journal scan behind the links. */
export function listChatTitles(
  core: PulseCore,
  leadTitleRoom: string | null,
  board?: BoardLabels
): Omit<HqChatLinksResult, 'links' | 'continues'> {
  return {
    leadTitles: boardLeadTitles(core, leadTitleRoom, board),
    ...(board ? { projectLabels: board.projects, projectAliases: board.aliases } : {}),
    ...(board && Object.keys(board.parents).length ? { projectParts: board.parents } : {})
  }
}

/** Custom build (hq-sweep-main-stall, P2 28.11): the launch links of `listChatLinks`, in its order,
 *  without the journal scan behind its `send` links (1.6 s on a cold 480 MB file) — those are never
 *  `launch`, and a Lead move keeps `launch` only from the stored links it replaces. */
export function listChatLaunchLinks(core: PulseCore): HqChatLink[] {
  const launches = withLeadMoves(core, storedLinks(core)).filter((link) => link.via === 'launch')
  return [...launches, ...inheritedLaunches(core, launches)]
}

/** Custom build (T29 23.12): who launched each chat first, whatever Lead it was moved to since. */
export function listRecordedLaunches(core: PulseCore): HqChatLink[] {
  const launches = storedLinks(core).filter((link) => link.via === 'launch')
  return [...launches, ...inheritedLaunches(core, launches)]
}

/** Custom build (hq-chain-parent, C5 30.11): a chat that continues another (a handoff, a context
 *  ceiling) has no launch link of its own — only `sessions.parent_session_id`. T6's chat 2 had none, so
 *  the cleanup took it for a chat the owner opened and left its tab open. It is launched by whoever
 *  launched the chain's first chat that has a launch link, at that time; a link of its own wins. */
function inheritedLaunches(core: PulseCore, launches: readonly HqChatLink[]): HqChatLink[] {
  const launchOf = new Map<string, HqChatLink>()
  for (const link of launches) {
    if (!launchOf.has(link.sessionId)) {
      launchOf.set(link.sessionId, link)
    }
  }
  const upOf = new Map<string, string>()
  for (const row of core.db
    .prepare(
      'SELECT session_id, parent_session_id FROM sessions WHERE parent_session_id IS NOT NULL ' +
        'ORDER BY last_activity_at DESC LIMIT ?'
    )
    .all(MAX_ROWS)) {
    upOf.set(String(row.session_id), String(row.parent_session_id))
  }
  const out: HqChatLink[] = []
  for (const sessionId of upOf.keys()) {
    if (launchOf.has(sessionId)) {
      continue
    }
    const seen = new Set([sessionId])
    let current = upOf.get(sessionId)
    for (let hop = 0; current && !seen.has(current) && hop < MAX_HOPS; hop += 1) {
      seen.add(current)
      const found = launchOf.get(current)
      if (found) {
        out.push({ ...found, sessionId })
        break
      }
      current = upOf.get(current)
    }
  }
  return out
}

// Why: the journal's `orca chat send` rows name the sending chat's thread in their title — written by
// hq-journal-send as «From <project>/<task>: …» — so chats that handed work before links were written
// still hang under the chat that sent it (owner 05.11: the tree was empty).
const SENT_FROM = /^From ([^\s/:]+\/[^\s:]+): /

function sentBefore(core: PulseCore, known: readonly HqChatLink[]): HqChatLink[] {
  const parentOf = new Map(known.map((link) => [link.sessionId, link.parentSessionId]))
  // Why: an answer sent back up to the parent is no new link; the first fact wins, no loops.
  const above = (from: string, target: string): boolean => {
    let current: string | undefined = from
    for (let hop = 0; current && hop < MAX_HOPS; hop += 1) {
      if (current === target) {
        return true
      }
      current = parentOf.get(current)
    }
    return false
  }
  const rows = core.db
    .prepare(
      `SELECT j.session_id AS child, j.title AS title, j.at AS at FROM journal j
         WHERE j.source = 'chat-send' AND j.session_id IS NOT NULL ORDER BY j.at ASC LIMIT ?`
    )
    .all(MAX_ROWS)
  const out: HqChatLink[] = []
  for (const row of rows) {
    const child = String(row.child)
    const address = SENT_FROM.exec(String(row.title))?.[1]
    if (!address || parentOf.has(child)) {
      continue
    }
    // Why: the chat working on that thread when it sent — the latest one opened by then.
    const sender = core.db
      .prepare(
        'SELECT session_id FROM sessions WHERE address = ? AND opened_at <= ? ' +
          'ORDER BY opened_at DESC LIMIT 1'
      )
      .get(address, Number(row.at))
    const parent = sender ? String(sender.session_id) : null
    if (!parent || above(parent, child)) {
      continue
    }
    parentOf.set(child, parent)
    out.push({
      sessionId: child,
      parentSessionId: parent,
      via: 'send',
      at: Number(row.at)
    })
  }
  return out
}

/** The chats' links in one place: where a handed-off chat went on, and which chat started which. */
/** Custom build (hq-chat-roles): the role `sessionId` was launched with; a relaunch with a role replaces it. */
export function setChatRole(
  core: PulseCore,
  input: { sessionId: string; role: HqChatRole; at: number }
): void {
  if (!input.sessionId || !isHqChatRole(input.role)) {
    return
  }
  core.db
    .prepare(
      'INSERT INTO chat_roles (session_id, role, at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(session_id) DO UPDATE SET role = excluded.role, at = excluded.at'
    )
    .run(input.sessionId, input.role, input.at)
}

/** Custom build (hq-chat-roles, Codex 15.11): a refused launch takes back the role it wrote. */
export function clearChatRole(core: PulseCore, sessionId: string): void {
  core.db.prepare('DELETE FROM chat_roles WHERE session_id = ?').run(sessionId)
}

export function chatRoleOf(core: PulseCore, sessionId: string): HqChatRole | null {
  const row = core.db.prepare('SELECT role FROM chat_roles WHERE session_id = ?').get(sessionId)
  const role = row?.role
  return isHqChatRole(role) ? role : null
}

/** Custom build (hq-intake-light): the chat was opened to start light. */
export function markIntakeChat(core: PulseCore, sessionId: string, at: number): void {
  core.db
    .prepare(
      'INSERT INTO chat_intake (session_id, at) VALUES (?, ?) ON CONFLICT(session_id) DO NOTHING'
    )
    .run(sessionId, at)
}

export function clearIntakeChat(core: PulseCore, sessionId: string): void {
  core.db.prepare('DELETE FROM chat_intake WHERE session_id = ?').run(sessionId)
}

export function intakeChat(core: PulseCore, sessionId: string): boolean {
  return !!core.db.prepare('SELECT 1 AS one FROM chat_intake WHERE session_id = ?').get(sessionId)
}

/** Custom build (hq-chat-pin, owner 19.12): a pinned chat is never closed by cleanup nor batched. */
export function pinChat(core: PulseCore, sessionId: string, at: number): void {
  core.db
    .prepare(
      'INSERT INTO chat_pins (session_id, at) VALUES (?, ?) ON CONFLICT(session_id) DO NOTHING'
    )
    .run(sessionId, at)
}

export function unpinChat(core: PulseCore, sessionId: string): void {
  core.db.prepare('DELETE FROM chat_pins WHERE session_id = ?').run(sessionId)
}

export function chatPinned(core: PulseCore, sessionId: string): boolean {
  return Boolean(
    core.db.prepare('SELECT 1 AS one FROM chat_pins WHERE session_id = ?').get(sessionId)
  )
}

/** Custom build (claude-handoff-model, owner 14.11): the chats `parentSessionId` started with
 *  `orca agent launch` at or after `since` (ms); a chat it only sent work to is not one of them. */
export function chatsLaunchedSince(
  core: PulseCore,
  parentSessionId: string,
  since: number
): string[] {
  return core.db
    .prepare(
      "SELECT session_id FROM chat_links WHERE parent_session_id = ? AND via = 'launch' AND at >= ?"
    )
    .all(parentSessionId, since)
    .map((row) => String(row.session_id))
}

export function pulseChats(core: () => PulseCore) {
  return {
    supervisorSuccessor: (id: string) => supervisorSuccessor(core(), id),
    reportParent: (id: string) => reportParentOf(core(), id),
    coordinators: (sessions: readonly string[]) => chatCoordinators(core(), sessions),
    deliverySession: (id: string) => uniqueContinuation(core(), id),
    recordedChain: (id: string) => recordedChain(core(), id),
    handoffsBehind: (ids: readonly string[]) => handoffsBehind(core(), ids),
    liveSessionOf: (sessionId: string): string => liveSessionOf(core(), sessionId),
    isOpen: (sessionId: string): boolean | null => chatOpen(core(), sessionId),
    link: (input: Parameters<typeof linkChat>[1]): boolean => linkChat(core(), input),
    list: (
      leadTitleRoom?: string | null,
      board?: BoardLabels,
      storedOnly?: boolean
    ): HqChatLinksResult => listChatLinks(core(), leadTitleRoom, board, storedOnly),
    titles: (leadTitleRoom: string | null, board?: BoardLabels) =>
      listChatTitles(core(), leadTitleRoom, board),
    /** Custom build (quiet-notifications): another agent launched or fed this chat. */
    isAgentOpened: (sessionId: string): boolean =>
      !!core()
        .db.prepare(
          'SELECT 1 AS one FROM chat_links WHERE session_id = ? UNION ALL ' +
            'SELECT 1 FROM sessions WHERE session_id = ? AND parent_session_id IS NOT NULL'
        )
        .get(sessionId, sessionId),
    launchLinks: (): HqChatLink[] => listChatLaunchLinks(core()),
    recordedLaunches: (): HqChatLink[] => listRecordedLaunches(core()),
    setRole: (input: Parameters<typeof setChatRole>[1]): void => setChatRole(core(), input),
    roleOf: (sessionId: string): HqChatRole | null => chatRoleOf(core(), sessionId),
    clearRole: (sessionId: string): void => clearChatRole(core(), sessionId),
    markIntake: (sessionId: string, at: number): void => markIntakeChat(core(), sessionId, at),
    clearIntake: (sessionId: string): void => clearIntakeChat(core(), sessionId),
    isIntake: (sessionId: string): boolean => intakeChat(core(), sessionId),
    pin: (sessionId: string, at: number): void => pinChat(core(), sessionId, at),
    unpin: (sessionId: string): void => unpinChat(core(), sessionId),
    isPinned: (sessionId: string): boolean => chatPinned(core(), sessionId),
    launchedSince: (parentSessionId: string, since: number): string[] =>
      chatsLaunchedSince(core(), parentSessionId, since),
    successorSince: (sessionId: string, since: number): string | null =>
      successorSince(core(), sessionId, since),
    moveLead: (input: HqLeadMoveInput): void => moveChatLead(core(), input),
    recordHandover: (input: HqLeadHandoverInput): void => recordLeadHandover(core(), input),
    /** Custom build (hq-task-lock, A3): the chat holding a plan row. */
    taskLockOf: (key: HqTaskKey): PulseTaskLock | null => taskLockOf(core(), key),
    setTaskLock: (lock: PulseTaskLock): void => setTaskLock(core(), lock),
    taskLockHolders: (): string[] => taskLockHolders(core()),
    taskLocks: (): PulseTaskLock[] => taskLocks(core()),
    /** Custom build (hq-task-progress, C7): the plan rows these chats hold. */
    taskRowsOf: (sessionIds: readonly string[]): HqTaskKey[] => taskRowsOf(core(), sessionIds),
    /** `between`: the chat that writes, which can be a later chat of a moved task, and the chat it writes to. */
    leadMoveOf: (
      chat: string,
      lead: string,
      between?: { from: string | null; to: string }
    ): string | null =>
      leadMoveOf(
        core(),
        chat,
        lead,
        () => (between?.from ? movedChatsOf(core(), between.from) : []),
        between?.to
      ),
    /** Custom build (T12): the Leads a reassign moved this Lead's chats to, newest first. */
    leadsReassignedTo: (leads: readonly string[]): { lead: string; sessionId: string }[] =>
      leadsReassignedTo(core(), leads)
  }
}
