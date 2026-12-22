// Custom build (chat-cleanup, hq-lead-handover): closing the chat a successor took over, and the sweep's
// close of an old Lead's chat — split out of ipc/claude-handoff.ts (max-lines, HX T1).
import { BrowserWindow } from 'electron'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { ClaudeHandoffOffer } from '../../shared/claude-handoff-file'
import { hqShownChats } from '../hq-sessions/hq-shown-chats'
import { getHqSessions } from '../hq-sessions/hq-sessions'
import { hqSubagentsHold } from '../hq-sessions/hq-live-subagents'
import { hqQueueHold, hqTurnRuns } from '../hq-sessions/hq-chat-queue'
import { hqSweepHeldLog } from '../hq-sessions/hq-sweep-held-log'
import { closeClaudeHandedOffChat } from './claude-handoff-successor'

export const NATIVE_CHAT_TAB = 'structured-agent-session-'

const held = hqSweepHeldLog()

/** The chat a successor continues: where it runs and its tab. */
export type ClaudeHandoffSource = Pick<ClaudeHandoffOffer, 'worktreeId' | 'tabId' | 'tabWorktreeId'>

export function nativeChatSessionId(tabId: string | undefined): string | null {
  return tabId?.startsWith(NATIVE_CHAT_TAB) ? tabId.slice(NATIVE_CHAT_TAB.length) : null
}

/** Custom build (chat-cleanup): the chat that wrote the handoff is done once its successor starts;
 *  closed like the tab's ×, so it stays reopenable from History. */
export async function closeHandedOffChat(
  runtime: OrcaRuntimeService,
  offer: ClaudeHandoffSource,
  launchedTabId: string | undefined,
  keepOpen?: () => boolean,
  /** Custom build (hq-smart-close): the caller writes the journal's close row with its own reason. */
  unrecorded?: boolean
): Promise<boolean> {
  if (!offer.tabId?.startsWith(NATIVE_CHAT_TAB) || offer.tabId === launchedTabId) {
    return false
  }
  const sessionId = offer.tabId.slice(NATIVE_CHAT_TAB.length)
  // Custom build (hq-close-keeps-messages, T2f 22.12): the one check of every close, whoever asks for it. Its queue
  // first, then the turn that may have taken a message from there, then, with nothing awaited any more, the caller's
  // reason and its subagents (HX T1, 10.12).
  const stays = async (): Promise<boolean> => {
    const waits = await hqQueueHold(sessionId)
    const why = waits?.why ?? ((await hqTurnRuns(sessionId)) ? 'its turn has not ended' : null)
    held(sessionId, sessionId, why)
    return why !== null || keepOpen?.() === true || hqSubagentsHold(sessionId) !== null
  }
  if (await stays()) {
    return false
  }
  // Custom build (hq-plus-sessions): the close is a step of the thread's life in the journal. Asked again right
  // before that row, since the journal syncs first: a close the journal noted must happen (Codex 05.12).
  if (!unrecorded) {
    const checked = await getHqSessions()
      ?.mayClose(sessionId, 'handoff', stays)
      .catch(() => null)
    // Why asked here without its answer: a journal that failed did not look at what came meanwhile.
    if (checked ? !checked.ok : await stays()) {
      return false
    }
  }
  const outcome = await closeClaudeHandedOffChat(
    {
      closeInRuntime: (worktreeSelector, tabId) =>
        runtime.parts.tabClose.closeMobileSessionTab(worktreeSelector, tabId, {
          reason: 'user',
          person: runtime.parts.chats.chatTabPerson(tabId.slice(NATIVE_CHAT_TAB.length))
        }),
      closeInWindow: (tabId) => {
        const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed())
        for (const window of windows) {
          window.webContents.send('claudeHandoff:closeChat', tabId)
        }
        return windows.length > 0
      },
      log: (message) => console.warn('[claude-handoff]', message)
    },
    offer,
    launchedTabId
  )
  return outcome !== 'failed'
}

/** Custom build (hq-lead-handover, T2): the sweep closes an old Lead's chat the way a handoff does.
 *  Custom build (chat-kept-while-shown): an automatic close (`unlessShown`) returns false and leaves the
 *  chat open while a window shows it; one the owner asked for closes regardless. */
export async function closeHqNativeChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  worktreeId: string,
  options: { unlessShown?: boolean; unrecorded?: boolean } = {}
): Promise<boolean> {
  const tabId = `${NATIVE_CHAT_TAB}${sessionId}`
  return closeHandedOffChat(
    runtime,
    { worktreeId, tabId, tabWorktreeId: worktreeId },
    undefined,
    options.unlessShown ? () => hqShownChats.has(sessionId) : undefined,
    options.unrecorded
  )
}
