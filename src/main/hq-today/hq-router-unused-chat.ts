import { closeHandedOffChat } from '../claude-handoff/claude-handoff-close-chat'
import { NATIVE_CHAT_TAB } from '../claude-handoff/native-chat-tab'
import { hqShownChats } from '../hq-sessions/hq-shown-chats'
import { readStructuredJournalPage } from '../runtime/orchestration/workers/archives/structured-worker-journal-page'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Only a tab this launch created, before anyone used it. Unknown history keeps the tab. */
export async function closeUnusedRouterChat(
  runtime: OrcaRuntimeService,
  store: Store,
  worktreeId: string,
  sessionId: string,
  tabId?: string
): Promise<void> {
  if (!tabId || !tabId.startsWith(NATIVE_CHAT_TAB)) {
    return
  }
  const record = runtime.parts.host.openedAgentSessionRecordStore()?.getRecord(sessionId)
  if (
    !record ||
    record.location.workspaceId !== worktreeId ||
    record.lastTurn ||
    record.conversationNameSource ||
    record.reopenedAt ||
    record.sleptAt
  ) {
    return
  }
  const page = await readStructuredJournalPage(sessionId, 1)
  if (!page || page.hasOlder || page.items.length || page.submissions?.length) {
    return
  }
  const keep = () => {
    const current = runtime.parts.host.openedAgentSessionRecordStore()?.getRecord(sessionId)
    const layout = store.getWorkspaceSession()
    const tab = layout.unifiedTabs?.[worktreeId]?.find((entry) => entry.id === tabId)
    return (
      !current ||
      !!current.lastTurn ||
      current.updatedAt !== record.updatedAt ||
      current.lease.runtimeFence !== record.lease.runtimeFence ||
      !tab ||
      tab.contentType !== 'agent-session' ||
      tab.entityId !== sessionId ||
      !!tab.lastFocusedAt ||
      !!tab.isPinned ||
      hqShownChats.has(sessionId) ||
      (layout.activeWorktreeId === worktreeId &&
        !!layout.tabGroups?.[worktreeId]?.some((group) => group.activeTabId === tabId))
    )
  }
  await closeHandedOffChat(
    runtime,
    { worktreeId, tabWorktreeId: worktreeId, tabId },
    undefined,
    keep,
    true
  )
}
