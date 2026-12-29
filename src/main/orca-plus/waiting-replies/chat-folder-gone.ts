// Custom build (chat-folder-gone, T38): a chat whose worktree or folder was removed from Orca can never
// start again. The host still admits a message to it and fails the start later, so a sender asks first.
import { stat } from 'node:fs/promises'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { agentSessionPinnedLaunchDirectory } from '../../runtime/agent-session/records/agent-session-record-launch-directory'
import { HqNotDeliveredError } from '../../hq-journal/hq-journal-send'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { mailStartBlock } from '../../runtime/orchestration/mailbox/structured-pointer/restored-mail-admission'
import type { StructuredSessionTurnOutcome } from '../../runtime/orchestration/turn-delivery/send-agent-turn'

/** By Orca's saved catalog, not the disk: an unplugged drive or an unreachable host is not «gone». */
export function chatFolderGone(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'reads'>,
  sessionId: string
): boolean {
  return (
    mailStartBlock(host, sessionId) === 'launchFolderMissing' && !host.reads.agentRunning(sessionId)
  )
}

/** Whether a start would find the chat's folder on this Mac now; an unplugged drive says no. A chat on
 *  another host, or one whose agent runs, is left to the host. */
export async function chatFolderReachable(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'reads'>,
  sessionId: string
): Promise<boolean> {
  const record = host.deps.store.getRecord(sessionId)
  const { resolveWorkspacePath } = host.deps
  if (
    !record ||
    !resolveWorkspacePath ||
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    record.location.wslDistro ||
    host.reads.agentRunning(sessionId)
  ) {
    return true
  }
  try {
    const path =
      agentSessionPinnedLaunchDirectory(record) ??
      (await resolveWorkspacePath(record.location.workspaceId))
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** The host took the turn, and its start found no folder. */
export function turnFoundNoFolder(outcome: StructuredSessionTurnOutcome | null): boolean {
  return (
    outcome?.kind === 'sent' &&
    outcome.submission?.dispatchState === 'rejected' &&
    outcome.submission.rejection?.kind === 'launchFolderMissing'
  )
}

export function chatFolderGoneError(): HqNotDeliveredError {
  return new HqNotDeliveredError(
    'The folder this chat ran in no longer exists, so it cannot start. Not delivered. Send to the chat that has the work now (`orca hq sessions --json`), or start a new one (`orca agent launch`).'
  )
}
