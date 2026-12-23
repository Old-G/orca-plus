// Custom build (handoff-on-screen, T24, owner 23.12): the chat on screen handed its work on, so the new
// chat takes its place — in HQ, in the workspace's pane or in the right sidebar. The window decides, as it
// alone knows what is on screen now and whether the owner is typing in the old chat.
import { useAppStore } from '@/store'
import { readNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { ephemeralDrafts } from '@/components/native-chat/drafts/native-chat-composer-draft-memory'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { canShowRightSidebarForView } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import type {
  AgentChatFocusOutcome,
  AgentChatFocusTarget
} from '../../../../../shared/agent-conversations/agent-chat-focus'
import { chooseCodeChat, renderedCodeChatTab } from '../code-chat/code-chat-panel-state'
import { bringBackAgentChat, focusAgentChat } from './agent-chat-focus-live'
import { chatTabOfSession } from './agent-chat-focus-plan'
import { hqChatsInView } from './hq-chat-in-view'
import { hqChatKey } from './hq-chat-list'
import { openChatInShownHq } from './hq-chat-open'

const STAYS: AgentChatFocusOutcome = { ok: false, failure: 'superseded' }

type Place = { kind: 'hq' } | { kind: 'sidebar' } | { kind: 'pane'; groupId: string }

/** Where this window shows the chat now; the same three places HqShownChatsReporter reports. */
function placeOnScreen(sessionId: string): Place | null {
  const state = useAppStore.getState()
  const tabId = `structured-agent-session-${sessionId}`
  if (state.activeView === 'hq') {
    return hqChatsInView().split('\n').includes(tabId) ? { kind: 'hq' } : null
  }
  const worktreeId = state.activeWorktreeId
  if (worktreeId && state.activeView === 'terminal' && !selectWorktreeCreationSurfaceShown(state)) {
    const group = (state.groupsByWorktree[worktreeId] ?? []).find(
      (entry) => entry.activeTabId === tabId
    )
    if (group) {
      return { kind: 'pane', groupId: group.id }
    }
  }
  return state.rightSidebarOpen &&
    canShowRightSidebarForView(state.activeView) &&
    renderedCodeChatTab() === tabId
    ? { kind: 'sidebar' }
    : null
}

function ownerIsTyping(sessionId: string): boolean {
  const draft = readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(sessionId))
  return (
    draft.text.trim() !== '' ||
    draft.images.length > 0 ||
    // A queued message open for editing has a draft of its own that does not name its chat.
    [...ephemeralDrafts.values()].some((edit) => edit.active)
  )
}

function placeToTake(sessionId: string): Place | null {
  return ownerIsTyping(sessionId) ? null : placeOnScreen(sessionId)
}

export async function showChatInPlaceOf(
  target: AgentChatFocusTarget,
  from: string
): Promise<AgentChatFocusOutcome> {
  const { worktreeId, sessionId } = target
  if (!placeToTake(from)) {
    return STAYS
  }
  const listed = () =>
    chatTabOfSession(useAppStore.getState().unifiedTabsByWorktree[worktreeId], sessionId)
  if (!listed()) {
    const failed = await bringBackAgentChat(target)
    if (failed) {
      return failed
    }
  }
  const tab = listed()
  // Asked again: the owner may have moved on or begun to type while the new tab was on its way.
  const place = placeToTake(from)
  if (!tab || !place) {
    return STAYS
  }
  if (place.kind === 'hq') {
    // `byAsk`: not the owner's pick, so a chat he has just asked for still opens.
    return openChatInShownHq(worktreeId, tab.id, { byAsk: true })
      ? { ok: true, where: 'hq', tabId: tab.id, reopened: false }
      : STAYS
  }
  const store = useAppStore.getState()
  const sameWorkspace = store.activeWorktreeId === worktreeId
  if (place.kind === 'sidebar') {
    // The panel lists its own workspace's chats only; switching the workspace would take the editor away.
    if (!sameWorkspace) {
      return STAYS
    }
    chooseCodeChat(worktreeId, hqChatKey(worktreeId, tab.id))
    return { ok: true, where: 'workspace', tabId: tab.id, reopened: false }
  }
  if (!sameWorkspace) {
    return focusAgentChat(target)
  }
  const activeGroup = store.activeGroupIdByWorktree[worktreeId]
  if (tab.groupId !== place.groupId) {
    store.moveUnifiedTabToGroup(tab.id, place.groupId, { recordInteraction: false })
  }
  store.activateTab(tab.id, { worktreeId })
  if (activeGroup && activeGroup !== place.groupId) {
    // He works in another pane of the split; the keyboard stays there.
    store.focusGroup(worktreeId, activeGroup)
  } else {
    store.setActiveTabType('agent-session', worktreeId)
  }
  return { ok: true, where: 'workspace', tabId: tab.id, reopened: false }
}
