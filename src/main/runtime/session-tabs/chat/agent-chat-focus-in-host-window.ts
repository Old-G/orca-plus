// Custom build (agent-focus): its own runtime layer, so upstream's window-ownership class stays as is.
import type { AgentChatFocusOutcome } from '../../../../shared/agent-conversations/agent-chat-focus'
import { OrcaRuntimeWithClosedTabReopen } from '../reopen/closed-tab-reopen-runtime'
import { resolveLocalStructuredSessionSnapshotKey } from '../restoration/mobile-session-structured-alias-merge'

export abstract class OrcaRuntimeWithAgentChatFocus extends OrcaRuntimeWithClosedTabReopen {
  /** Custom build (agent-focus): the window shows the chat and answers what it did; rejects with
   *  `renderer_unavailable` when no window is open, or when none shows this workspace. */
  focusAgentChatInHostWindow(
    worktreeId: string,
    sessionId: string,
    /** Custom build (handoff-on-screen): show it only in this chat's place. */
    inPlaceOf?: string
  ): Promise<AgentChatFocusOutcome> {
    // A record can spell the path differently from the key the window lists its tabs under.
    const windowKey = resolveLocalStructuredSessionSnapshotKey(
      this.mobileSessionTabsByWorktree,
      (id) => this.workspaceSessions.tryGetHostId(id),
      worktreeId
    )
    const notifier = this.windowNotifierFor(windowKey)
    if (!notifier?.focusAgentChat) {
      return Promise.reject(new Error('renderer_unavailable'))
    }
    return notifier.focusAgentChat({
      worktreeId: windowKey,
      sessionId,
      ...(inPlaceOf ? { inPlaceOf } : {})
    })
  }
}
