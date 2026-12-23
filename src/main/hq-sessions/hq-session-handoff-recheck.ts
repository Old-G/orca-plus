// Custom build (T19): the sweep's own look for a handoff nobody took up — the chat's `done` was missed,
// or Orca+ restarted right after it, and the offer that starts the next chat was never raised.
import type { HqLiveSession } from '../../shared/hq-sessions'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { CLAUDE_HANDOFF_SUCCESSOR_WINDOW_MS } from '../claude-handoff/claude-handoff-claims'
import { claudeSessionIdOf } from '../claude-handoff/claude-handoff-profile-files'
import { NATIVE_CHAT_TAB } from '../claude-handoff/claude-handoff-close-chat'

/** Chats whose turn is over and that no chat continues, quiet no longer than a handoff counts as fresh. */
export function hqHandoffRecheckChats(
  live: readonly HqLiveSession[],
  now: number
): HqLiveSession[] {
  return live.filter(
    (session) =>
      session.tabOpen &&
      session.state !== 'closed' &&
      !session.midTurn &&
      !session.handedOffTo &&
      session.worktreeId !== null &&
      now - session.lastActivityAt < CLAUDE_HANDOFF_SUCCESSOR_WINDOW_MS
  )
}

export async function recheckHqHandoffs(
  chats: readonly HqLiveSession[],
  record: (sessionId: string) => AgentSessionRecord | null,
  recheck: (worktreeId: string, claudeSessionId: string, tabId: string) => Promise<void>
): Promise<void> {
  for (const chat of chats) {
    const claudeSessionId = claudeSessionIdOf(record(chat.sessionId))
    if (claudeSessionId && chat.worktreeId) {
      await recheck(chat.worktreeId, claudeSessionId, `${NATIVE_CHAT_TAB}${chat.sessionId}`)
    }
  }
}
