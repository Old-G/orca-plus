// Custom build (agent-focus): `orca agent focus` shows one chat on screen in this host's window.
import {
  agentChatFocusFailureMessage,
  type AgentChatFocusOutcome,
  type AgentFocusResult
} from '../../../shared/agent-conversations/agent-chat-focus'
import { AGENT_CONVERSATION_REFUSAL_CODES as CODES } from '../../../shared/agent-conversations/agent-conversation-contracts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import type { ChatTabsPart } from '../session-tabs/chat/chat-tabs-part'
import type { SavedSessionsPart } from '../workspaces/session-hosts/saved-sessions-part'
import type { ResolvedAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'

type FocusRuntime = {
  parts: {
    chats: Pick<ChatTabsPart, 'focusAgentChatInHostWindow'>
    sessions: Pick<SavedSessionsPart, 'getWorkspaceLabel'>
  }
}

const NO_WINDOW =
  'No Orca window is open on this host, so there is nothing to show the chat in. Open Orca and try again.'

/** Shows the chat the window can show (open, or back from History) and says where it ended up. */
export async function focusAgentConversation(
  runtime: FocusRuntime,
  resolved: ResolvedAgentConversation
): Promise<AgentFocusResult> {
  if (resolved.kind === 'terminal') {
    throw new AgentConversationRefusal(
      CODES.terminalUnsupported,
      `Agent ${resolved.orcaSessionId} is a terminal agent, not a chat. Show its terminal with \`orca terminal switch --terminal <handle>\`; \`orca agent show\` lists the handle.`
    )
  }
  const running = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
  if (running.kind === 'other-host') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      'That chat runs on another host. Run this on that host, or add `--environment <host>`.'
    )
  }
  // The chat's tab belongs to the session that runs its conversation now (after /clear, the successor).
  const current =
    running.kind === 'here'
      ? running
      : { sessionId: resolved.record.sessionId, record: resolved.record }
  const { location } = current.record
  if (location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      'That chat runs on another host. Run this on that host, or add `--environment <host>`.'
    )
  }
  const worktreeId = location.workspaceId
  let outcome: AgentChatFocusOutcome
  try {
    outcome = await runtime.parts.chats.focusAgentChatInHostWindow(worktreeId, current.sessionId)
  } catch (error) {
    const reason = error instanceof Error ? error.message : ''
    throw new AgentConversationRefusal(
      CODES.unavailable,
      reason === 'agent_chat_focus_timeout'
        ? "The Orca window did not answer in time, so Orca can't say whether the chat is on screen."
        : NO_WINDOW
    )
  }
  if (!outcome.ok) {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      agentChatFocusFailureMessage(outcome.failure)
    )
  }
  const label = runtime.parts.sessions.getWorkspaceLabel(worktreeId, LOCAL_EXECUTION_HOST_ID)
  return {
    orcaSessionId: resolved.orcaSessionId,
    worktreeId,
    ...(label ? { workspace: label.workspace } : {}),
    tabId: outcome.tabId,
    where: outcome.where,
    reopened: outcome.reopened,
    confirmed: true
  }
}
