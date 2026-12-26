// Custom build (hq-chat-open): the session screen's side of a chat opened alone from HQ+ — how asking
// the Mac for it stands, and what closing its tab or continuing a terminal in chat does to the screen.
import { useCallback, useEffect, useState } from 'react'
import { chatPaneKey } from '../../../src/shared/agent-session/view/structured-agent-session-projection'
import type { StructuredSessionOpenSource } from '../../../src/shared/agent-session/view/open-structured-agent-session'
import { HQ_PANE_PARAM } from '../navigation/hq-chat-route'
import type { MobileSessionGroups } from './mobile-session-groups'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import type { SwitchSessionTabOptions } from './tabs/use-mobile-session-tab-switching'
import {
  hqChatSessionId,
  useHqChatFocus,
  type HqChatAsk,
  type HqChatFocus
} from './use-hq-chat-focus'
import type {
  OpenMobileNativeSessionOptions,
  useMobileStructuredSessionOpening
} from './use-mobile-structured-session-opening'

export type MobileSessionHqChatOpening = {
  ask: HqChatAsk
  setAsk: (ask: HqChatAsk) => void
  /** Opens the chat a pane names and records whether the Mac answered. */
  openRequestedSession: (
    source: StructuredSessionOpenSource,
    options?: OpenMobileNativeSessionOptions
  ) => Promise<void>
  /** Switches to a chat already listed, which needs no answer from the Mac. */
  switchRequestedTab: (tab: MobileSessionTab, options?: SwitchSessionTabOptions) => void
}

export function useMobileSessionHqChatOpening({
  route,
  tabSwitching,
  tabReconciliation,
  openNativeSession
}: Pick<MobileSessionGroups, 'route' | 'tabSwitching' | 'tabReconciliation'> & {
  openNativeSession: ReturnType<typeof useMobileStructuredSessionOpening>
}): MobileSessionHqChatOpening {
  const { hqChatPane } = route
  const { switchSessionTab } = tabSwitching
  const { fetchSessionTabs } = tabReconciliation
  const [ask, setAsk] = useState<HqChatAsk>(() =>
    hqChatSessionId(hqChatPane) === null ? 'answered' : 'asking'
  )
  const openRequestedSession = useCallback(
    async (source: StructuredSessionOpenSource, options?: OpenMobileNativeSessionOptions) => {
      setAsk('asking')
      const answered = await openNativeSession(source, options).catch(() => false)
      if (answered && hqChatPane !== null) {
        // The opened chat may not be in the tab list yet, and only a listed chat counts as open.
        await fetchSessionTabs().catch(() => {})
      }
      setAsk(answered ? 'answered' : 'dropped')
    },
    [openNativeSession, hqChatPane, fetchSessionTabs]
  )
  const switchRequestedTab = useCallback(
    (tab: MobileSessionTab, options?: SwitchSessionTabOptions) => {
      setAsk('answered')
      switchSessionTab(tab, options)
    },
    [switchSessionTab]
  )
  return { ask, setAsk, openRequestedSession, switchRequestedTab }
}

type CloseActions = MobileSessionGroups['closeActions']

/** The HQ+ chat over the session's groups; `hqChat` is null for a session opened outside HQ+. */
export function useMobileSessionHqChat({
  route,
  connection,
  workspace,
  tabState,
  terminalState,
  creation,
  markdownActions,
  tabSwitching,
  hqChatOpening,
  closeActions
}: Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'workspace'
  | 'tabState'
  | 'terminalState'
  | 'creation'
  | 'markdownActions'
  | 'tabSwitching'
  | 'hqChatOpening'
  | 'closeActions'
>) {
  const { hqChatPane, worktreeId, router } = route
  const { ask, setAsk, openRequestedSession } = hqChatOpening
  const hqChat = useHqChatFocus({
    paneKey: hqChatPane,
    sessionTabs: tabState.sessionTabs,
    activeSessionTabId: tabState.activeSessionTabId,
    tabsLoaded: terminalState.terminalsLoaded,
    connected: connection.connState === 'connected',
    worktreeMissing: workspace.worktreeResolution === 'missing',
    ask: creation.creating ? 'asking' : ask,
    reopen: (tab) => {
      const sessionId = hqChatSessionId(hqChatPane)
      if (tab) {
        tabSwitching.switchSessionTab(tab)
      } else if (sessionId !== null) {
        void openRequestedSession({ kind: 'notification', sessionId, worktreeId })
      }
    },
    leave: markdownActions.requestLeaveSession
  })
  const shown = hqChat?.view === 'chat'
  useEffect(() => {
    // A chat that was shown and then leaves the list was closed; asking again would reopen it on the Mac.
    if (shown && ask === 'dropped') {
      setAsk('answered')
    }
  }, [shown, ask, setAsk])
  const closingWith = (chat: HqChatFocus, leaves: boolean): CloseActions => ({
    ...closeActions,
    handleCloseSessionTab: (tab, ...rest) =>
      chat.closeTab(tab, () => closeActions.handleCloseSessionTab(tab, ...rest), leaves)
  })
  return {
    hqChat,
    /** "Continue in chat" closes the terminal through this one and stays for the chat that replaces it. */
    closeActions: hqChat ? closingWith(hqChat, false) : closeActions,
    /** The menu's Close goes back to HQ+ once the chat itself is closed. */
    leavingCloseActions: hqChat ? closingWith(hqChat, true) : closeActions,
    /** Makes a chat started from this screen the one it shows. */
    showInHqChat: hqChat
      ? (sessionId: string) => {
          router.setParams({ [HQ_PANE_PARAM]: chatPaneKey(sessionId) })
          setAsk('dropped')
        }
      : null
  }
}
