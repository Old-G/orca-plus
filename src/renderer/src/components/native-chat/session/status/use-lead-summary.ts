// Custom build (lead-summary-pin): the summary a lead's cards keep above its newest answer.
import { useCallback, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredAgentSessionTargetForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { chatPaneKeySessionId } from '../../../../../../shared/agent-session/view/chat-pane-address'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { LeadSummary } from '../../../../../../shared/agent-session/requests/lead-summary-pin'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const NO_SUBSCRIPTION = (): (() => void) => () => {}

/** The runtime serving the chat's tab — a remote host's chat is read there; local once the tab is gone. */
export function chatSessionRuntime(sessionId: string): RuntimeClientTarget {
  const state = useAppStore.getState()
  const tab = Object.values(state.unifiedTabsByWorktree)
    .flat()
    .find(
      (candidate) => candidate.contentType === 'agent-session' && candidate.entityId === sessionId
    )
  return (tab ? structuredAgentSessionTargetForTab(state, tab) : null) ?? { kind: 'local' }
}

/** Undefined for any chat but a lead's, and while its summary is its newest answer. */
export function leadSummaryOf(sessionId: string): LeadSummary | undefined {
  return getStructuredAgentSessionStatusFeed(chatSessionRuntime(sessionId))
    .getSnapshot()
    .get(sessionId)?.leadSummary
}

export function useLeadSummary(sessionId: string | null): LeadSummary | undefined {
  // Resolved each render: a remote chat's tab can arrive after its card.
  const feed = sessionId ? getStructuredAgentSessionStatusFeed(chatSessionRuntime(sessionId)) : null
  const subscribe = useCallback(
    (listener: () => void) =>
      feed && sessionId ? feed.subscribeSession(sessionId, listener) : NO_SUBSCRIPTION(),
    [feed, sessionId]
  )
  return useSyncExternalStore(subscribe, () =>
    feed && sessionId ? feed.getSnapshot().get(sessionId)?.leadSummary : undefined
  )
}

/** The same for a sidebar row; a subagent's row stands under its parent's chat and has none. */
export function useAgentRowLeadSummary(
  agent: Pick<DashboardAgentRow, 'paneKey' | 'childRow' | 'rowSource'>
): LeadSummary | undefined {
  const own = !agent.childRow && agent.rowSource !== 'subagent'
  return useLeadSummary(own ? chatPaneKeySessionId(agent.paneKey) : null)
}
