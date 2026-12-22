// Custom build (chat-cleanup, hq-lead-handover): closing the chat a successor took over, and the sweep's
// close of an old Lead's chat — split out of ipc/claude-handoff.ts (max-lines, HX T1).
import { BrowserWindow } from 'electron'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { ClaudeHandoffOffer } from '../../shared/claude-handoff-file'
import { hqShownChats } from '../hq-sessions/hq-shown-chats'
import { getHqSessions } from '../hq-sessions/hq-sessions'
import { hqSubagentsHold } from '../hq-sessions/hq-live-subagents'
import { closeClaudeHandedOffChat } from './claude-handoff-successor'

export const NATIVE_CHAT_TAB = 'structured-agent-session-'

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
  // Custom build (chat-kept-while-shown): checked right before the journal notes the close, never after —
  // a close the journal noted must happen, or HQ would count an open chat as closed (Codex 05.12).
  if (keepOpen?.()) {
    return false
  }
  // HX T1 (owner 10.12): a chat whose subagents still run stays open, before the journal notes a close.
  if (hqSubagentsHold(offer.tabId.slice(NATIVE_CHAT_TAB.length))) {
    return false
  }
  // Custom build (hq-plus-sessions): the close is a step of the thread's life in the journal.
  if (!unrecorded) {
    const checked = await getHqSessions()
      ?.mayClose(offer.tabId.slice(NATIVE_CHAT_TAB.length), 'handoff')
      .catch(() => null)
    // HX T1 (Codex r1): subagents that started while the journal synced deny the close; the tab stays.
    if (checked && !checked.ok) {
      return false
    }
  }
  const outcome = await closeClaudeHandedOffChat(
    {
      closeInRuntime: (worktreeSelector, tabId) =>
        runtime.closeMobileSessionTab(worktreeSelector, tabId, {
          reason: 'user',
          person: runtime.chatTabPerson(tabId.slice(NATIVE_CHAT_TAB.length))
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

/** Custom build (hq-close-keeps-messages, T2c 22.12): `close`s a chat `to` took over once what waits in its
 *  queue is there; without the dispatcher it just closes. */
export function closeTakenOverChat(
  from: string,
  to: string,
  close: () => Promise<boolean>
): Promise<boolean> {
  return getHqSessions()?.closeTakenOver(from, to, close) ?? close()
}

/** Custom build (hq-close-keeps-messages, T2c 22.12): `orca hq reassign` closes the old Lead once what waits in
 *  its queue is with the chat that leads now. Looked up at the close, up to ten minutes after the reassign: a
 *  Lead whose team came back stays open. */
export async function closeReassignedLead(
  runtime: OrcaRuntimeService,
  sessionId: string,
  worktreeId: string
): Promise<boolean> {
  const names = [sessionId, runtime.pulseGetSession(sessionId)?.address ?? '']
  const named = runtime.pulseChats().leadsReassignedTo(names)[0]?.sessionId
  const next = named ? runtime.pulseLiveSessionOf(named) : sessionId
  // Why itself too: the new Lead's handoffs may lead back to the old one.
  if (next === sessionId) {
    return false
  }
  return closeTakenOverChat(sessionId, next, () =>
    closeHqNativeChat(runtime, sessionId, worktreeId)
  )
}
