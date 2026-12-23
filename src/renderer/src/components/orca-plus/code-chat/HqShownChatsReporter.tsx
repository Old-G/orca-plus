// Custom build (chat-kept-while-shown, owner 05.12: «чат не закрывался, пока он открыт и активен в правом
// сайдбаре»): tells the main process which chats this window shows now — every pane's active chat tab while
// the workbench is on screen, and the right sidebar's Chat panel — so HQ's cleanup leaves them open, however
// long they are quiet. Window focus does not matter; HQ, Settings and other pages over the panes hide them.
// Custom build (chat-kept-while-shown, owner 10.12: a chat read in HQ closed under him after its handoff):
// the chats whose body HQ has on screen count too, while HQ is the page in front.
import { useEffect, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { renderedCodeChatTab, useCodeChatChoices } from './code-chat-panel-state'
import { hqChatsInView, subscribeHqChatsInView } from '../hq/hq-chat-in-view'

const NATIVE_CHAT_TAB = 'structured-agent-session-'
/** Well inside the Mac's three-minute hold of a web client's report. */
const HQ_SHOWN_REPEAT_MS = 60_000

/** The chat tabs in sight, sorted so an unchanged view sends nothing. */
export function shownChatTabs(input: {
  workbenchVisible: boolean
  paneTabs: readonly (string | null | undefined)[]
  sidebarVisible: boolean
  sidebarTab: string | null
  /** The chats whose body HQ shows; empty when HQ is not the page in front. */
  hqTabs?: readonly string[]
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
  for (const tab of input.hqTabs ?? []) {
    if (tab.startsWith(NATIVE_CHAT_TAB)) {
      tabs.add(tab)
    }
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
  const hqInFront = useAppStore((state) => state.activeView === 'hq')
  const hqTabs = useSyncExternalStore(subscribeHqChatsInView, hqChatsInView)
  const key = shownChatTabs({
    workbenchVisible,
    paneTabs: paneKey.split('\n'),
    sidebarVisible: sidebarShown && sidebarOpen,
    sidebarTab: renderedCodeChatTab(),
    hqTabs: hqInFront && hqTabs ? hqTabs.split('\n') : []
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
    const stopRepeating = installWindowVisibilityInterval({
      run: send,
      intervalMs: HQ_SHOWN_REPEAT_MS
    })
    // Why (T23b): a web client's report says whether the page is in focus, so a change of it is told at once.
    window.addEventListener('focus', send)
    window.addEventListener('blur', send)
    document.addEventListener('visibilitychange', send)
    return () => {
      stopRepeating()
      window.removeEventListener('focus', send)
      window.removeEventListener('blur', send)
      document.removeEventListener('visibilitychange', send)
    }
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
