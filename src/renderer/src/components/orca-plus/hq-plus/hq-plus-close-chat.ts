import { useAppStore } from '@/store'
import { toast } from 'sonner'
import type { HqChatItem } from '../hq/hq-chat-list'

function changed(): false {
  toast.error('This tab changed. Select the chat again before closing it.')
  return false
}

export function closeHqPlusChat(item: HqChatItem): boolean {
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
    return !!state.closeUnifiedTab(tab.id, {
      preserveWorktreeSelection: true,
      preserveAgentSession: true
    })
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
