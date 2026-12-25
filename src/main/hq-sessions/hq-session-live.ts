// Custom build (hq-plus-sessions): what each chat is doing now, put together from the journal's
// sessions, the agents' live status, the open tabs and what the owner last looked at.
import { hqChatAddress, type HqSession, type HqSessionInput } from '../../shared/hq-journal'
import { hqSessionClosed, type HqLiveSession } from '../../shared/hq-sessions'
import type { HqChatRole } from '../../shared/hq-chat-role'
import type { Store } from '../persistence/loading-store/store'

import {
  isNativeLocalLocation,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { RuntimeWorktreePsResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { splitWorktreeId } from '../../shared/worktree/id'

const NATIVE_CHAT_TAB = 'structured-agent-session-'

/** The chat a tab or pane key belongs to (`structured-agent-session-<id>[:<tab>]`); null for others. */
export function hqChatSessionOf(key: string): string | null {
  if (!key.startsWith(NATIVE_CHAT_TAB)) {
    return null
  }
  const rest = key.slice(NATIVE_CHAT_TAB.length)
  const colon = rest.indexOf(':')
  return (colon === -1 ? rest : rest.slice(0, colon)) || null
}

export type HqAgentSighting = {
  sessionId: string
  state: 'working' | 'waiting' | 'blocked' | 'done' | string
  updatedAt: number
}

export function hqChatInventory(
  ps: RuntimeWorktreePsResult | null,
  record: (sessionId: string) => AgentSessionRecord | null
) {
  const agents: HqAgentSighting[] = (ps?.worktrees ?? []).flatMap((worktree) =>
    worktree.agents.flatMap((agent) => {
      const sessionId = hqChatSessionOf(agent.paneKey)
      return sessionId
        ? [
            {
              sessionId,
              state: agent.mainAgent?.state ?? agent.state,
              updatedAt: agent.updatedAt
            }
          ]
        : []
    })
  )
  const retired = (id: string, worktree: string, closedAt: number) => {
    if (!ps || ps.truncated || !ps.hostScope?.hostIds.includes(LOCAL_EXECUTION_HOST_ID)) {
      return false
    }
    const saved = record(id)
    const repo = splitWorktreeId(worktree)?.repoId
    return (
      !!repo &&
      !!saved &&
      isNativeLocalLocation(saved.location) &&
      saved.location.workspaceKind === 'git-worktree' &&
      saved.location.workspaceId === worktree &&
      saved.lease.claimStatus === 'released' &&
      !saved.lease.unreconciled &&
      saved.lastTurn?.state === 'settled' &&
      saved.lastTurn.at <= closedAt &&
      (saved.reopenedAt ?? 0) <= closedAt &&
      ps.worktrees.some(
        (w) => w.repoId === repo && w.hostId === LOCAL_EXECUTION_HOST_ID && w.isMainWorktree
      ) &&
      !ps.worktrees.some((w) => w.worktreeId === worktree || w.priorWorktreeIds?.includes(worktree))
    )
  }
  return { agents, retired, unread: ps === null }
}

export type HqChatTab = {
  sessionId: string
  worktreeId: string
  lastFocusedAt: number | null
  createdAt?: number
  /** On screen now: the active tab of the active workspace. */
  focused: boolean
  pinned?: boolean
}

/** The native-chat tabs open in the workspace session, and which one is on screen. */
export function hqChatTabs(store: Partial<Pick<Store, 'getWorkspaceSession'>>): HqChatTab[] {
  const session = store.getWorkspaceSession?.()
  if (!session) {
    return []
  }
  const tabs: HqChatTab[] = []
  for (const [worktreeId, list] of Object.entries(session.unifiedTabs ?? {})) {
    const groups = session.tabGroups?.[worktreeId] ?? []
    const activeGroup = groups.find(
      (group) => group.id === session.activeGroupIdByWorktree?.[worktreeId]
    )
    for (const tab of list) {
      if (tab.contentType && tab.contentType !== 'agent-session') {
        continue
      }
      const sessionId =
        (tab.contentType === 'agent-session' && tab.entityId) || hqChatSessionOf(tab.id)
      if (!sessionId) {
        continue
      }
      tabs.push({
        sessionId,
        worktreeId,
        lastFocusedAt: tab.lastFocusedAt ?? null,
        createdAt: tab.createdAt,
        ...(tab.isPinned ? { pinned: true } : {}),
        focused: session.activeWorktreeId === worktreeId && activeGroup?.activeTabId === tab.id
      })
    }
  }
  return tabs
}

/** The chats with a tab open; null when the workspace session could not be read or lists none yet
 *  (just after start a chat would read as closed). */
export function hqChatTabIds(store: Pick<Store, 'getWorkspaceSession'>): Set<string> | null {
  try {
    const ids = new Set(hqChatTabs(store).map((tab) => tab.sessionId))
    return ids.size > 0 ? ids : null
  } catch (error) {
    console.warn('[hq-sessions] chat tabs not read', error)
    return null
  }
}

export type HqLiveInputs = {
  sessions: readonly HqSession[]
  /** Custom build (T2f 22.12): no chat's state could be read; an open one then counts as mid-turn. */
  unread?: boolean
  stored?: (sessionId: string) => HqSession | null
  retired?: (sessionId: string, worktreeId: string, closedAt: number) => boolean
  agents: readonly HqAgentSighting[]
  tabs: readonly HqChatTab[]
  /** Chats with a question to the owner still open. */
  asking: ReadonlySet<string>
  contextPct: ReadonlyMap<string, number>
  name: (sessionId: string) => string | null
  /** Custom build (hq-chat-roles): the role the chat was launched with. */
  role?: (sessionId: string) => HqChatRole | null
  /** Custom build (hq-chat-pin, owner 19.12): the owner pinned the chat; same effect as a pinned tab. */
  pinned?: (sessionId: string) => boolean
  /** Custom build (owner-asks): the chats with an answer to his message he has not read; null while unknown. */
  unreadAnswers?: ReadonlySet<string> | null
  /** Custom build (hq-handoff-parked, T7): the chat that continues it after a handoff; null for none. */
  successor?: (sessionId: string) => string | null
  /** For a chat the journal has not seen yet: its project and room, by workspace. */
  placeOfWorktree: (worktreeId: string) => { project: string | null; workspace: string }
  /** Orca's window has focus; a shown tab in a window behind another app is not in front of him. */
  windowFocused: boolean
  /** Custom build (T2 22.12): a window has reported what it shows; then only `shownChats` are on screen. */
  windowReported?: boolean
  /** Custom build (chat-kept-while-shown): the chats a window shows now, as the windows report them. */
  shownChats?: ReadonlySet<string>
  /** T21: when each chat was last closed; one closed lately is listed however long ago it last spoke. */
  closes?: ReadonlyMap<string, number>
  now: number
}

export function hqLiveSessions(inputs: HqLiveInputs): HqLiveSession[] {
  const agents = new Map(inputs.agents.map((agent) => [agent.sessionId, agent]))
  const tabs = new Map<string, HqChatTab>()
  const pinned = new Set<string>()
  for (const tab of inputs.tabs) {
    if (tab.pinned) {
      pinned.add(tab.sessionId)
    }
    const current = tabs.get(tab.sessionId)
    if (
      !current ||
      (tab.focused && !current.focused) ||
      (tab.focused === current.focused && (tab.lastFocusedAt ?? 0) > (current.lastFocusedAt ?? 0))
    ) {
      tabs.set(tab.sessionId, tab)
    }
  }
  const known = new Map(inputs.sessions.map((session) => [session.sessionId, session]))
  const ids = new Set([...known.keys(), ...tabs.keys(), ...(inputs.closes?.keys() ?? [])])
  const hqPins = new Set([...ids].filter((sessionId) => inputs.pinned?.(sessionId) === true))
  for (const sessionId of hqPins) {
    pinned.add(sessionId)
  }
  const live: HqLiveSession[] = []
  for (const sessionId of ids) {
    // Open tabs can outlive both the journal's time window and its row limit.
    const session = known.get(sessionId) ?? inputs.stored?.(sessionId) ?? null
    const tab = tabs.get(sessionId) ?? null
    if (!session && !tab) {
      continue
    }
    const closedAt = inputs.closes?.get(sessionId)
    const agent = agents.get(sessionId) ?? null
    const worktreeId = session?.worktreeId ?? tab?.worktreeId ?? null
    const place = session || !worktreeId ? null : inputs.placeOfWorktree(worktreeId)
    const state: HqLiveSession['state'] =
      agent?.state === 'working'
        ? 'working'
        : agent?.state === 'waiting' || agent?.state === 'blocked' || inputs.asking.has(sessionId)
          ? 'waiting'
          : !tab || session?.state === 'closed'
            ? 'closed'
            : 'done'
    // A removed checkout can leave a saved tab. Keep the history and drafts intact.
    const retired =
      state === 'closed' &&
      tab &&
      !agent &&
      !tab.focused &&
      !pinned.has(sessionId) &&
      !inputs.shownChats?.has(sessionId) &&
      session?.closedAt != null &&
      session.worktreeId === tab.worktreeId &&
      // Why not the tab's createdAt (T29): a restart makes every tab anew; a reopen is in the chat's record.
      (tab.lastFocusedAt ?? 0) < session.closedAt &&
      inputs.retired?.(sessionId, tab.worktreeId, session.closedAt)
    const successor = inputs.successor?.(sessionId) ?? null
    live.push({
      sessionId,
      address: session?.address ?? null,
      project: session?.project ?? place?.project ?? null,
      workspace: session?.workspace ?? place?.workspace ?? '_unassigned',
      worktreeId,
      name: inputs.name(sessionId),
      state,
      midTurn:
        agent?.state === 'working' ||
        agent?.state === 'waiting' ||
        agent?.state === 'blocked' ||
        (inputs.unread === true && tab !== null),
      lastActivityAt: Math.max(session?.lastActivityAt ?? 0, agent?.updatedAt ?? 0),
      contextPct: inputs.contextPct.get(sessionId) ?? session?.contextPct ?? null,
      ownerAt: tab && !retired ? (tab.focused ? inputs.now : tab.lastFocusedAt) : null,
      onScreen:
        tab?.focused === true &&
        inputs.windowFocused &&
        (inputs.windowReported !== true || inputs.shownChats?.has(sessionId) === true),
      ...(tab && inputs.shownChats?.has(sessionId) === true ? { shown: true } : {}),
      tabOpen: tab !== null && !retired,
      ...(pinned.has(sessionId) ? { pinned: true } : {}),
      ...(hqPins.has(sessionId) ? { hqPin: true } : {}),
      // Why null counts: right after a restart nobody knows yet, and a closed chat is the costlier guess.
      ...(inputs.unreadAnswers === null || inputs.unreadAnswers?.has(sessionId)
        ? { answerUnread: true }
        : {}),
      role: inputs.role?.(sessionId) ?? null,
      ...(successor && successor !== sessionId ? { handedOffTo: successor } : {}),
      ...(closedAt === undefined ? {} : { closedAt })
    })
  }
  return live.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}

/**
 * HX T1 (owner 10.12): the one «closed» mark. A chat whose tab is gone — closed by hand or any path
 * that skipped the sweep's close — is written `closed` in the sessions table, so every reader of that
 * table sees what HQ+'s live view sees. Only once the tabs were read, never mid-turn, never a chat a
 * window shows, and only a native chat whose agent no longer runs (`idle`); a terminal agent has no
 * native tab to miss. At its last activity, no journal line: the next finished turn writes `done` newer.
 */
export function hqTabClosedNotes(input: {
  sessions: readonly HqSession[]
  live: readonly HqLiveSession[]
  /** The tabs were read and list some; else every chat would read as closed. */
  tabsRead: boolean
  /** The chats a window shows now, with a tab or without (the right sidebar). */
  shown: ReadonlySet<string>
  /** A native chat whose agent process is gone; false for a running one or no native chat. */
  idle: (sessionId: string) => boolean
}): HqSessionInput[] {
  if (!input.tabsRead) {
    return []
  }
  const known = new Map(input.sessions.map((session) => [session.sessionId, session]))
  const notes: HqSessionInput[] = []
  for (const chat of input.live) {
    const session = known.get(chat.sessionId)
    if (
      !session ||
      hqSessionClosed(session) ||
      chat.tabOpen ||
      chat.midTurn ||
      input.shown.has(chat.sessionId) ||
      // Codex r2: a turn the journal has not caught up with yet would later undo the close.
      chat.lastActivityAt > session.lastActivityAt ||
      !input.idle(chat.sessionId)
    ) {
      continue
    }
    // Why +1: a replayed sighting of the same finished turn (equal time) must not undo the close (Codex r1).
    notes.push({ ...session, state: 'closed', at: session.lastActivityAt + 1 })
  }
  return notes
}

/**
 * Custom build (chat-send-anywhere): an open, named chat with no thread gets its address at first
 * sight, not at its first report — a chat in one long first turn can be found and written to.
 * A stored address wins; a nameless chat waits for its name (its session id still reaches it).
 * Custom build (hq-chat-roles, owner 14.11): a new address is one no other chat holds — `held` says
 * whether one does — so two chats named alike get `-2`, `-3`, and a role chat's carries its role.
 */
export function hqAddressOpenChats(
  live: readonly HqLiveSession[],
  stored: (sessionId: string) => HqSession | null,
  now: number,
  held: (address: string, sessionId: string) => boolean = () => false
): { live: HqLiveSession[]; notes: HqSessionInput[] } {
  const notes: HqSessionInput[] = []
  const given = new Set(live.flatMap((chat) => (chat.address ? [chat.address] : [])))
  const addressed = live.map((chat) => {
    if (chat.address || !chat.tabOpen || chat.state === 'closed' || !chat.name) {
      return chat
    }
    const known = stored(chat.sessionId)
    if (known?.address) {
      return { ...chat, address: known.address }
    }
    const address = hqChatAddress(chat.project, chat.name, chat.sessionId, {
      role: chat.role,
      taken: (candidate) => given.has(candidate) || held(candidate, chat.sessionId)
    })
    given.add(address)
    notes.push(
      known
        ? { ...known, address, at: known.lastActivityAt }
        : {
            sessionId: chat.sessionId,
            address,
            agent: null,
            worktreeId: chat.worktreeId,
            workspace: chat.workspace,
            project: chat.project,
            state: chat.state,
            contextPct: null,
            parentSessionId: null,
            taskRef: null,
            at: chat.lastActivityAt || now
          }
    )
    return { ...chat, address }
  })
  return { live: addressed, notes }
}
