// Custom build (agent-focus): shows one chat for `orca agent focus`. A chat asked for from elsewhere
// opens in HQ's messenger when that is in front (openChatInShownHq); otherwise its workspace shows it,
// the way a clicked notification does. A closed chat comes back from its record first, as HQ's
// «Bring back chat» does. Main resolved the chat from this host's records, so every step names the
// local host, never the host of a same-ID workspace the window has selected.
import {
  revealStructuredSession,
  withStructuredSessionRestoreTimeout
} from '@/lib/agent-session/open/structured-session-restore'
import { revealWorkspaceSurface } from '@/lib/workspace/activation/workspace-surface-reveal'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentChatFocusOutcome,
  AgentChatFocusTarget
} from '../../../../../shared/agent-conversations/agent-chat-focus'
import { canShowChatInHq, chatTabOfSession, focusFailureOfReveal } from './agent-chat-focus-plan'
import { hqNewChatAsk } from './hq-chat-ask'
import { openChatInShownHq } from './hq-chat-open'
import { refreshLocalStructuredSessionWorktreeTabs } from '@/runtime/local-structured-session-tabs-sync/inventory-refresh'
import { revealFloatingWorkspacePanel } from '@/components/floating-terminal/workspace/floating-workspace-panel-reveal'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'

const LOCAL_HOST: RuntimeClientTarget = { kind: 'local' }

function currentChatTab(worktreeId: string, sessionId: string) {
  return chatTabOfSession(useAppStore.getState().unifiedTabsByWorktree[worktreeId], sessionId)
}

/** Brings a closed chat back to the list without selecting it, and waits until its tab is listed;
 *  says why when it cannot. The owner's newer pick must not be overridden, so showing waits. */
export async function bringBackAgentChat(
  target: AgentChatFocusTarget
): Promise<AgentChatFocusOutcome | null> {
  const { worktreeId, sessionId } = target
  const outcome = await revealStructuredSession({
    worktreeId,
    sessionId,
    target: LOCAL_HOST,
    activate: false
  })
  const failure = focusFailureOfReveal(outcome)
  if (failure) {
    return { ok: false, failure }
  }
  // The restore was unselected, which publishes no new snapshot version: re-accept the current one.
  await withStructuredSessionRestoreTimeout(
    refreshLocalStructuredSessionWorktreeTabs(worktreeId, { reacceptCurrentVersion: true })
  ).catch(() => undefined)
  return null
}

export async function focusAgentChat(target: AgentChatFocusTarget): Promise<AgentChatFocusOutcome> {
  const { worktreeId, sessionId } = target
  let newest: (() => boolean) | null = null
  let tab = currentChatTab(worktreeId, sessionId)
  const reopened = !tab
  if (!tab) {
    // A workspace this window does not list cannot show a chat.
    if (!useAppStore.getState().getKnownWorktreeById(worktreeId)) {
      return { ok: false, failure: 'unavailable' }
    }
    // Registered only now: a request that fails early must not cancel the owner's pending HQ open.
    newest = hqNewChatAsk()
    const failed = await bringBackAgentChat(target)
    if (failed) {
      return failed
    }
    tab = currentChatTab(worktreeId, sessionId)
    if (tab && newest && !newest()) {
      return { ok: false, failure: 'superseded' }
    }
  }
  if (!tab) {
    return { ok: false, failure: 'unavailable' }
  }
  if (canShowChatInHq(worktreeId) && openChatInShownHq(worktreeId, tab.id)) {
    return { ok: true, where: 'hq', tabId: tab.id, reopened }
  }
  const store = useAppStore.getState()
  if (isFloatingWorkspaceId(worktreeId)) {
    // The window's own opener: focusing a chat must not rewrite the saved floating-terminal setting.
    if (
      !revealFloatingWorkspacePanel(store, { openForWindow: store.openFloatingWorkspaceForWindow })
    ) {
      return { ok: false, failure: 'unavailable' }
    }
    if (!(await panelVisible())) {
      return { ok: false, failure: 'unavailable' }
    }
  } else {
    // Only a selected paired twin of this very workspace needs the local host named; any other
    // switch keeps the reveal's own recency stamp for the workspace being left.
    if (
      store.activeWorktreeId === worktreeId &&
      store.activeWorkspaceExecutionHostId !== LOCAL_EXECUTION_HOST_ID
    ) {
      store.setActiveWorktree(worktreeId, LOCAL_EXECUTION_HOST_ID)
    }
    revealWorkspaceSurface(useAppStore.getState(), worktreeId)
  }
  store.focusGroup(worktreeId, tab.groupId)
  store.activateTab(tab.id)
  store.setActiveTabType('agent-session', worktreeId)
  return { ok: true, where: 'workspace', tabId: tab.id, reopened }
}

/** The floating panel opens a frame after the opener runs; confirm only once it is open. */
async function panelVisible(): Promise<boolean> {
  for (let waited = 0; waited < 1_500; waited += 50) {
    if (selectFloatingWorkspacePanelVisible(useAppStore.getState())) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return selectFloatingWorkspacePanelVisible(useAppStore.getState())
}
