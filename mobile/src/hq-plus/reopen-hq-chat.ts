import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { chatPaneKey } from '../../../src/shared/agent-session/view/structured-agent-session-projection'
import { hqChatQuery } from '../navigation/hq-chat-route'
import { workspaceRouteHref } from '../navigation/workspace-execution-host'
import {
  mobileStructuredSessionHref,
  openMobileStructuredSession
} from '../session/native-chat/agent-session/open-mobile-structured-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** Brings a closed chat back from the Mac's History; null when the Mac opened anything but that chat. */
export async function reopenHqChat({
  client,
  current,
  hostId,
  sessionId,
  worktreeId,
  executionHost
}: {
  client: RpcClient
  current: () => boolean
  hostId: string
  sessionId: string
  worktreeId: string
  executionHost?: ExecutionHostId
}): Promise<string | null> {
  const result = await openMobileStructuredSession({
    client,
    current,
    source: { kind: 'history', structuredSession: { sessionId, workspaceId: worktreeId } }
  })
  return result.kind === 'opened' &&
    result.target.sessionId === sessionId &&
    result.target.worktreeId === worktreeId
    ? workspaceRouteHref(
        `${mobileStructuredSessionHref(hostId, result.target)}&${hqChatQuery(chatPaneKey(sessionId))}`,
        executionHost
      )
    : null
}
