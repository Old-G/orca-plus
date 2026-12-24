// Custom build (chat-folder-gone, T38): a chat whose worktree or folder was removed from Orca can never
// start again. The host still admits a message to it and fails the start later, so a sender asks first.
import { HqNotDeliveredError } from '../../hq-journal/hq-journal-send'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { mailStartBlock } from '../../runtime/orchestration/mailbox/structured-pointer/restored-mail-admission'
import type { StructuredSessionTurnOutcome } from '../../runtime/orchestration/turn-delivery/send-agent-turn'

/** By Orca's saved catalog, not the disk: an unplugged drive or an unreachable host is not «gone». */
export function chatFolderGone(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'agentRunning'>,
  sessionId: string
): boolean {
  return mailStartBlock(host, sessionId) === 'launchFolderMissing' && !host.agentRunning(sessionId)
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
