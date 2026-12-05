// Custom build (chat-kept-while-shown, owner 05.12: «чат не закрывался, пока он открыт и активен в правом
// сайдбаре»): tells the main process which chats this window shows now — every pane's active chat tab while
// the workbench is on screen, and the right sidebar's Chat panel — so HQ's cleanup leaves them open, however
// long they are quiet. Window focus does not matter; HQ, Settings and other pages over the panes hide them.
import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { renderedCodeChatTab, useCodeChatChoices } from './code-chat-panel-state'

const NATIVE_CHAT_TAB = 'structured-agent-session-'
/** Well inside the Mac's three-minute hold of a web client's report. */
const HQ_SHOWN_REPEAT_MS = 60_000

/** The chat tabs in sight, sorted so an unchanged view sends nothing. */
export function shownChatTabs(input: {
  workbenchVisible: boolean
  paneTabs: readonly (string | null | undefined)[]
  sidebarVisible: boolean
  sidebarTab: string | null
}): string[] {
  const tabs = new Set<string>()
  if (input.workbenchVisible) {
    for (const tab of input.paneTabs) {
      if (tab?.startsWith(NATIVE_CHAT_TAB)) {
        tabs.add(tab)
      }
    }
  }
  if (input.sidebarVisible && input.sidebarTab?.startsWith(NATIVE_CHAT_TAB)) {
    tabs.add(input.sidebarTab)
  }
  return [...tabs].sort()
}

export function HqShownChatsReporter({
  workbenchVisible,
  sidebarShown
}: {
  workbenchVisible: boolean
  /** The right sidebar can show on this page at all. */
  sidebarShown: boolean
}): null {
  useCodeChatChoices()
  const paneKey = useAppStore((state) => {
    const worktreeId = state.activeWorktreeId
    return worktreeId
      ? (state.groupsByWorktree[worktreeId] ?? [])
          .map((group) => group.activeTabId ?? '')
          .join('\n')
      : ''
  })
  const sidebarOpen = useAppStore((state) => state.rightSidebarOpen)
  const key = shownChatTabs({
    workbenchVisible,
    paneTabs: paneKey.split('\n'),
    sidebarVisible: sidebarShown && sidebarOpen,
    sidebarTab: renderedCodeChatTab()
  }).join('\n')
  useEffect(() => {
    const report = window.api?.hqProjects?.shownChats
    if (!report) {
      return
    }
    const send = (): void => {
      void report(key ? key.split('\n') : []).catch(() => {})
    }
    send()
    if (!key) {
      return
    }
    // Why: a web client's report expires on the Mac unless repeated; a window's simply stays fresh. A hidden
    // browser tab stops renewing it and renews at once when shown again.
    return installWindowVisibilityInterval({ run: send, intervalMs: HQ_SHOWN_REPEAT_MS })
  }, [key])
  // Why: a sign-in gate can replace the shell without a reload; what it showed is no longer in sight.
  useEffect(
    () => () => {
      void window.api?.hqProjects?.shownChats?.([]).catch(() => {})
    },
    []
  )
  return null
}
