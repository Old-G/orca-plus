// Custom build (agent-focus): the pure decisions behind `orca agent focus` in the window — which tab
// is the chat's, and what a failed reveal means. The hands are in agent-chat-focus-live.ts.
import type { AgentChatFocusFailure } from '../../../../../shared/agent-conversations/agent-chat-focus'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import type { StructuredSessionRevealOutcome } from '@/lib/agent-session/open/structured-session-restore'

/** The chat's own tab among a workspace's tabs: a chat tab's entity is its session. */
export function chatTabOfSession<T extends { contentType?: string; entityId?: string | null }>(
  tabs: readonly T[] | undefined,
  sessionId: string
): T | undefined {
  return (tabs ?? []).find(
    (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
  )
}

/** Why a chat could not come back from History, or null when the host republished its tab. */
export function focusFailureOfReveal(
  outcome: StructuredSessionRevealOutcome
): AgentChatFocusFailure | null {
  if (outcome === 'gone') {
    return 'gone'
  }
  if (outcome === 'host-cannot-open' || outcome === 'background-unsupported') {
    return 'host-cannot-open'
  }
  // A published target names its session; a removed workspace or an unreachable host does not.
  return typeof outcome === 'object' && 'sessionId' in outcome ? null : 'unavailable'
}

/** HQ's chat list is built from the dashboard, which has no floating workspace: a chat there would
 *  show "starting" in HQ while nothing confirms it, so its own workspace shows it. */
export function canShowChatInHq(worktreeId: string): boolean {
  return !isFloatingWorkspaceId(worktreeId)
}
