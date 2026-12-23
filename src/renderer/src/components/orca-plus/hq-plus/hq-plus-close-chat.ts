import { useAppStore } from '@/store'
import { toast } from 'sonner'
import { useMemo, useSyncExternalStore } from 'react'
import { translate } from '@/i18n/i18n'
import {
  afterPendingTab,
  isTabClosePending
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { HqChatItem } from '../hq/hq-chat-list'
import { HQ_ANSWER_WAIT_MS } from './hq-card-settling'

// Custom build (hq-plus-instant): main owns the layout and takes seconds to drop a tab; HQ+ leaves
// the chat out of its own lists from the click, and shows it in its place again if main refused.
let closing: ReadonlySet<string> = new Set()
/** Closes main has yet to answer, the ones back in the list included. */
const unanswered = new Set<string>()
const listeners = new Set<() => void>()

function setClosing(tabId: string, on: boolean): void {
  const next = new Set(closing)
  if (on) {
    next.add(tabId)
  } else {
    next.delete(tabId)
  }
  closing = next
  for (const listener of listeners) {
    listener()
  }
}

function hideUntilClosed(tabId: string, onRefused?: () => void): void {
  if (!isTabClosePending(tabId)) {
    return
  }
  const bringBack = (): void => {
    setClosing(tabId, false)
    onRefused?.()
    toast(
      translate(
        'auto.hqPlus.closeChat.noAnswerYet',
        'No confirmation yet that the chat closed — it is back in the list.'
      ),
      { id: `hq-chat-unclosed-${tabId}` }
    )
  }
  if (unanswered.has(tabId)) {
    // Why: a repeat close joins the pending one, so there is nothing new to wait for.
    if (!closing.has(tabId)) {
      // Why after the click: the screen dismisses the chat's card once this returns.
      queueMicrotask(bringBack)
    }
    return
  }
  unanswered.add(tabId)
  setClosing(tabId, true)
  const watchdog = setTimeout(bringBack, HQ_ANSWER_WAIT_MS)
  afterPendingTab(tabId, (closed) => {
    clearTimeout(watchdog)
    unanswered.delete(tabId)
    setClosing(tabId, false)
    // Why the store: a tab deleted with its workspace is answered null too, and is gone.
    const tabs = Object.values(useAppStore.getState().unifiedTabsByWorktree).flat()
    if (closed === null && tabs.some((tab) => tab.id === tabId)) {
      onRefused?.()
      toast.error(
        translate(
          'auto.hqPlus.closeChat.refused',
          'The chat did not close — it is back in the list.'
        )
      )
    }
  })
}

/** The chats HQ+ lists: without the ones the owner is closing. */
export function useHqPlusOpenChats(items: HqChatItem[]): HqChatItem[] {
  const hidden = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => closing
  )
  return useMemo(
    () =>
      hidden.size === 0
        ? items
        : items.filter((item) => item.kind !== 'chat' || !hidden.has(item.tab.id)),
    [items, hidden]
  )
}

function changed(): false {
  toast.error('This tab changed. Select the chat again before closing it.')
  return false
}

export function closeHqPlusChat(item: HqChatItem, onRefused?: () => void): boolean {
  const state = useAppStore.getState()
  const all = Object.values(state.unifiedTabsByWorktree).flat()
  if (item.kind === 'chat') {
    const matches = all.filter((t) => t.id === item.tab.id)
    const tab = matches[0]
    if (
      matches.length !== 1 ||
      !tab ||
      tab.contentType !== 'agent-session' ||
      tab.entityId !== item.tab.entityId ||
      tab.executionHostId !== item.tab.executionHostId ||
      tab.worktreeId !== item.worktreeId
    ) {
      return changed()
    }
    const closed = !!state.closeUnifiedTab(tab.id, {
      preserveWorktreeSelection: true,
      preserveAgentSession: true
    })
    hideUntilClosed(tab.id, onRefused)
    return closed
  }
  const { tabId, worktreeId } = item.card
  const tabs = all.filter(
    (t) =>
      t.worktreeId === worktreeId &&
      t.contentType === 'terminal' &&
      (t.id === tabId || t.entityId === tabId)
  )
  const tab = tabs[0]
  if (tabs.length !== 1 || !tab || all.some((t) => t !== tab && t.id === tab.id)) {
    return changed()
  }
  return !!state.closeUnifiedTab(tab.id, { preserveWorktreeSelection: true })
}
