// Custom build (hq-chats): the HQ chat list — every agent session in one list, ordered by what it
// needs from the user. Native chats come from their tabs (a chat before its first turn has no
// card); terminal agents come from their dashboard cards.
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  dashboardCardDisplayState,
  type DashboardCard,
  type DashboardCardDisplayState,
  type DashboardCardHostKind,
  type DashboardSnapshot,
  type DashboardWorkspace
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { structuredAgentSessionIdOfTab } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { hqChatLeadRoleFromName, type HqChatRole } from '../../../../../shared/hq-chat-role'

export type HqChatGroup = 'needs' | 'working' | 'done' | 'quiet'

export const HQ_CHAT_GROUP_ORDER: readonly HqChatGroup[] = ['needs', 'working', 'done', 'quiet']

type HqChatBase = {
  /** Stable selection identity, unique across workspaces. */
  key: string
  group: HqChatGroup
  displayState: DashboardCardDisplayState
  agentType: AgentType
  card: DashboardCard | null
  repoId: string
  worktreeId: string
  projectName: string
  worktreeName: string
  hostKind: DashboardCardHostKind
  /** Newest first within a group. */
  sortAt: number
  /** Custom build (hq-stable-chat-order): when the chat took its place in the list — its tab's creation;
   *  activity never moves it. */
  placedAt: number
}

export type HqChatItem =
  | (HqChatBase & { kind: 'chat'; tab: Tab })
  | (HqChatBase & { kind: 'terminal'; card: DashboardCard })

export function hqChatKey(worktreeId: string, tabId: string): string {
  return `${worktreeId}\u0000${tabId}`
}

/** The chat a key names; null for a terminal's key. */
export function hqChatOfKey(key: string): { worktreeId: string; sessionId: string } | null {
  const [worktreeId, tabId] = key.split('\u0000')
  const sessionId = tabId ? structuredAgentSessionIdOfTab(tabId) : null
  return sessionId ? { worktreeId, sessionId } : null
}

/** Custom build (hq-stable-chat-order): newest place first; what a chat does never moves it (owner 25.11). */
export function compareHqChatPlacement(a: HqChatItem, b: HqChatItem): number {
  return b.placedAt - a.placedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
}

/** Custom build (hq-lead-always-shown, owner 10.12): the lead role a chat's own name announces
 *  («LEAD · …», «SUB-LEAD · …»), for a lead launched without a recorded role. */
export function hqChatLeadRoleByName(item: HqChatItem): HqChatRole | null {
  const names =
    item.kind === 'chat'
      ? [item.tab.customLabel, item.tab.label, item.card?.conversationName]
      : [item.card.conversationName]
  for (const name of names) {
    const role = hqChatLeadRoleFromName(name)
    if (role) {
      return role
    }
  }
  return null
}

/** The tab a chat lives in; a terminal's agents may share it with their split panes. */
export function hqChatTabId(item: HqChatItem): string {
  return item.kind === 'chat' ? item.tab.id : item.card.tabId
}

function groupForCard(card: DashboardCard | null): HqChatGroup {
  if (!card) {
    return 'quiet'
  }
  if (card.bucket === 'attention') {
    return 'needs'
  }
  if (card.bucket === 'working') {
    return 'working'
  }
  return dashboardCardDisplayState(card) === 'done' ? 'done' : 'quiet'
}

function base(
  card: DashboardCard | null,
  workspace: DashboardWorkspace,
  fallbackSortAt: number,
  placedAt: number
): Omit<HqChatBase, 'key' | 'agentType'> {
  return {
    group: groupForCard(card),
    displayState: card ? dashboardCardDisplayState(card) : 'idle',
    card,
    repoId: workspace.repoId,
    worktreeId: workspace.worktreeId,
    projectName: workspace.repoName,
    worktreeName: workspace.worktreeName,
    hostKind: card?.hostKind ?? workspace.hostKind,
    sortAt: card ? card.stateChangedAt || card.startedAt : fallbackSortAt,
    placedAt
  }
}

/** Builds the list from the live board and the open native-chat tabs. The board must name every open
 *  chat's workspace (`includeOpenChats`, T30): a chat of one it does not list is dropped. */
export function buildHqChatList(
  snapshot: Pick<DashboardSnapshot, 'cards' | 'workspaces'>,
  structuredTabs: readonly Tab[],
  /** Custom build (hq-stable-chat-order): a terminal tab's creation, for a terminal agent's place. */
  terminalTabCreatedAt: (worktreeId: string, tabId: string) => number | undefined = () => undefined
): HqChatItem[] {
  const workspaces = new Map((snapshot.workspaces ?? []).map((w) => [w.worktreeId, w]))
  const cardsByTab = new Map<string, DashboardCard>()
  for (const card of snapshot.cards) {
    cardsByTab.set(hqChatKey(card.worktreeId, card.tabId), card)
  }
  const items: HqChatItem[] = []
  const chatKeys = new Set<string>()
  for (const tab of structuredTabs) {
    const workspace = workspaces.get(tab.worktreeId)
    if (!workspace || tab.contentType !== 'agent-session' || !tab.agentSessionAgent) {
      continue
    }
    const key = hqChatKey(tab.worktreeId, tab.id)
    chatKeys.add(key)
    const card = cardsByTab.get(key) ?? null
    items.push({
      ...base(card, workspace, tab.lastFocusedAt ?? tab.createdAt, tab.createdAt),
      key,
      kind: 'chat',
      agentType: tab.agentSessionAgent,
      tab
    })
  }
  for (const card of snapshot.cards) {
    const key = hqChatKey(card.worktreeId, card.tabId)
    const workspace = workspaces.get(card.worktreeId)
    if (chatKeys.has(key) || !workspace) {
      continue
    }
    items.push({
      ...base(
        card,
        workspace,
        0,
        terminalTabCreatedAt(card.worktreeId, card.tabId) ?? card.startedAt
      ),
      key: card.paneKey,
      kind: 'terminal',
      card,
      agentType: card.agentType
    })
  }
  return items.sort((a, b) => b.sortAt - a.sortAt)
}

// Custom build (hq-history): how long a read finish keeps its mark in the list.
export const HQ_RECENTLY_DONE_MS = 12 * 60 * 60 * 1000

/** Finished and already read, lately: the chat that just left Done for its project's section. */
export function hqChatRecentlyDone(item: HqChatItem, now: number): boolean {
  const card = item.card
  return (
    card !== null &&
    card.dotState === 'done' &&
    !card.unseen &&
    now - (card.stateChangedAt || card.startedAt) < HQ_RECENTLY_DONE_MS
  )
}

export function groupHqChats(items: readonly HqChatItem[]): Record<HqChatGroup, HqChatItem[]> {
  const groups: Record<HqChatGroup, HqChatItem[]> = { needs: [], working: [], done: [], quiet: [] }
  for (const item of items) {
    groups[item.group].push(item)
  }
  return groups
}

/** The chat HQ shows: the first candidate still listed (the one clicked, then the one last
 *  shown), else the first that needs the user or is working; null leaves the pane empty. */
export function pickHqChat(
  items: readonly HqChatItem[],
  candidates: readonly (string | null)[]
): string | null {
  for (const candidate of candidates) {
    // Why: a request names a tab; a terminal's chat is keyed by its pane, so the tab finds its pane.
    const item =
      items.find((entry) => entry.key === candidate) ??
      items.find((entry) => hqChatKey(entry.worktreeId, hqChatTabId(entry)) === candidate)
    if (candidate && item) {
      return item.key
    }
  }
  return (
    items.find((item) => item.group === 'needs')?.key ??
    items.find((item) => item.group === 'working')?.key ??
    null
  )
}

/** The waiting chat after `current` in list order, wrapping round; null when none waits. */
export function nextHqWaitingChat(
  needs: readonly HqChatItem[],
  current: string | null
): string | null {
  if (needs.length === 0) {
    return null
  }
  const index = needs.findIndex((item) => item.key === current)
  return needs[(index + 1) % needs.length].key
}

/** Two-letter mark for a project avatar: initials of its first two words, else its first two letters. */
export function hqProjectInitials(name: string): string {
  const words = name.split(/[\s._-]+/).filter(Boolean)
  const letters = words.length >= 2 ? `${words[0][0]}${words[1][0]}` : (words[0] ?? '?').slice(0, 2)
  return letters.toUpperCase()
}
