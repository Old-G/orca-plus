// Custom build (agent-focus): `orca agent focus` asks the window to show one chat, and the window
// answers with what it did. These are the request, the reply and the words the CLI prints.

/** What main asks of the window: show this chat, bringing it back from History when it has no tab. */
export type AgentChatFocusTarget = {
  worktreeId: string
  sessionId: string
  /** Custom build (handoff-on-screen, T24): only where this chat is on screen now, and in its place; the
   *  window itself is not raised. */
  inPlaceOf?: string
}

export type AgentChatFocusRequest = AgentChatFocusTarget & { requestId: string }

export type AgentChatFocusFailure =
  /** The record is gone, so nothing can come back. */
  | 'gone'
  /** The host that holds the chat cannot open it in this build. */
  | 'host-cannot-open'
  /** The window does not know the workspace, or the chat did not appear after it came back. */
  | 'unavailable'
  /** The owner picked another chat while this one came back; it is back in the list, not shown. */
  | 'superseded'

export type AgentChatFocusReply =
  | {
      requestId: string
      ok: true
      /** `hq`: HQ's chats messenger was in front and showed the chat; `workspace`: its workspace tab. */
      where: 'hq' | 'workspace'
      tabId: string
      /** The chat had no tab and came back from History first. */
      reopened: boolean
    }
  | { requestId: string; ok: false; failure: AgentChatFocusFailure }

/** The window's answer once main has raised the window. */
export type AgentChatFocusOutcome =
  | { ok: true; where: 'hq' | 'workspace'; tabId: string; reopened: boolean }
  | { ok: false; failure: AgentChatFocusFailure }

export type AgentFocusResult = {
  orcaSessionId: string
  worktreeId: string
  /** The workspace's name, when Orca knows it. */
  workspace?: string
  tabId: string
  where: 'hq' | 'workspace'
  reopened: boolean
  /** The window answered that it showed the chat; always true in a successful result. */
  confirmed: true
}

export function agentChatFocusFailureMessage(failure: AgentChatFocusFailure): string {
  switch (failure) {
    case 'gone':
      return 'That chat is gone from this Orca: its record no longer exists, so it cannot be brought back.'
    case 'host-cannot-open':
      return "The host that holds that chat can't open it. Update Orca on that host."
    case 'unavailable':
      return "Orca couldn't show that chat: its workspace is not open in the window, or it did not come back. Open the workspace and try again."
    case 'superseded':
      return 'The owner opened another chat while this one came back from History, so it was not shown. It is back in the list.'
  }
}

/** The one or two lines `orca agent focus` prints. */
export function formatAgentFocusResult(result: AgentFocusResult): string {
  const place =
    result.where === 'hq'
      ? 'HQ chats'
      : result.workspace
        ? `workspace ${result.workspace}`
        : `workspace ${result.worktreeId}`
  return [
    `Shown on screen in ${place} (tab ${result.tabId}).`,
    ...(result.reopened ? ['Brought back from History.'] : [])
  ].join('\n')
}
