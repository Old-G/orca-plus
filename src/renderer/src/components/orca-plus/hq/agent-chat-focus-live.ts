// Custom build (agent-focus): shows one chat for `orca agent focus`. A chat asked for from elsewhere
// opens in HQ's messenger when that is in front (openChatInShownHq); otherwise its workspace shows it,
// the way a clicked notification does. A closed chat comes back from its record first, as HQ's
// «Bring back chat» does.
import { revealStructuredSession } from '@/lib/agent-session/open/structured-session-restore'
import { revealWorkspaceSurface } from '@/lib/workspace/activation/workspace-surface-reveal'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store'
import type {
  AgentChatFocusOutcome,
  AgentChatFocusTarget
} from '../../../../../shared/agent-conversations/agent-chat-focus'
import { chatTabOfSession, focusFailureOfReveal } from './agent-chat-focus-plan'
import { openChatInShownHq } from './hq-chat-open'
import { refreshHqHistoryChatTabs } from './hq-history-open'

function currentChatTab(worktreeId: string, sessionId: string) {
  return chatTabOfSession(useAppStore.getState().unifiedTabsByWorktree[worktreeId], sessionId)
}

/** Brings a closed chat back and waits until its tab is listed; says why when it cannot. */
async function bringBack(target: AgentChatFocusTarget): Promise<AgentChatFocusOutcome | null> {
  const { worktreeId, sessionId } = target
  const outcome = await revealStructuredSession({ worktreeId, sessionId })
  const failure = focusFailureOfReveal(outcome)
  if (failure) {
    return { ok: false, failure }
  }
  const host = runtimeTargetForOwnerEnvironment(
    runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), worktreeId)
  )
  await refreshHqHistoryChatTabs(worktreeId, sessionId, host).catch(() => undefined)
  return null
}

export async function focusAgentChat(target: AgentChatFocusTarget): Promise<AgentChatFocusOutcome> {
  const { worktreeId, sessionId } = target
  let tab = currentChatTab(worktreeId, sessionId)
  const reopened = !tab
  if (!tab) {
    // A workspace this window does not list cannot show a chat.
    if (!useAppStore.getState().getKnownWorktreeById(worktreeId)) {
      return { ok: false, failure: 'unavailable' }
    }
    const failed = await bringBack(target)
    if (failed) {
      return failed
    }
    tab = currentChatTab(worktreeId, sessionId)
  }
  if (!tab) {
    return { ok: false, failure: 'unavailable' }
  }
  if (openChatInShownHq(worktreeId, tab.id)) {
    return { ok: true, where: 'hq', tabId: tab.id, reopened }
  }
  const store = useAppStore.getState()
  revealWorkspaceSurface(store, worktreeId)
  store.focusGroup(worktreeId, tab.groupId)
  store.activateTab(tab.id)
  store.setActiveTabType('agent-session', worktreeId)
  return { ok: true, where: 'workspace', tabId: tab.id, reopened }
}
