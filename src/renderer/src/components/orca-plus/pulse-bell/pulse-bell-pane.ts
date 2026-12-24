// Custom build (hq-card-to-chat): the terminal or chat tab a bell item names. Apart from the bell's
// actions, whose popups carry «To chat» themselves.
import type { PulseBellPaneRef } from '../../../../../shared/pulse-bell'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { useAppStore } from '@/store'
import { openChatInShownHq } from '../hq/hq-chat-open'

export function paneRefTabId(ref: PulseBellPaneRef): string | undefined {
  return ref.tabId ?? parsePaneKey(ref.paneKey)?.tabId
}

/** Custom build (hq-closed-loop): also HQ+'s «Open» on a terminal agent's run. False: that tab is not
 *  open any more. */
export function openPane(ref: PulseBellPaneRef): boolean {
  const { worktreeId } = ref
  if (!worktreeId) {
    return false
  }
  const tabId = paneRefTabId(ref)
  const listed = (): boolean =>
    (useAppStore.getState().tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === tabId)
  if (openChatInShownHq(worktreeId, tabId)) {
    return listed()
  }
  if (activateAndRevealWorkspace(worktreeId, { revealInSidebar: false }) === false) {
    return false
  }
  if (ref.tabId && activateStructuredAgentSessionTab({ worktreeId, tabId: ref.tabId })) {
    return true
  }
  if (!tabId || !listed()) {
    return false
  }
  useAppStore.getState().setActiveTabType('terminal', worktreeId)
  const parsed = parsePaneKey(ref.paneKey)
  activateTabAndFocusPane(tabId, parsed?.tabId === tabId ? parsed.leafId : null, {
    flashFocusedPane: true,
    scrollToBottomIfOutputSinceLastView: true
  })
  return true
}
