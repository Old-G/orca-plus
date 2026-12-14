// Custom build (agent-focus): asks the window to show one chat, then raises the window.
import { app, type BrowserWindow } from 'electron'

import type {
  AgentChatFocusOutcome,
  AgentChatFocusReply,
  AgentChatFocusTarget
} from '../../../shared/agent-conversations/agent-chat-focus'
import { focusExistingMainWindow } from '../activation/focus-existing-window'
import { requestRendererReply } from './renderer-reply-request'

// A chat that comes back from History waits on the host's reveal and the tab refresh, 5 s each.
const AGENT_CHAT_FOCUS_TIMEOUT_MS = 20_000

/** Shows the chat in the window, then raises the window; rejects when the window cannot answer. */
export async function focusAgentChatInWindow(
  mainWindow: BrowserWindow,
  target: AgentChatFocusTarget
): Promise<AgentChatFocusOutcome> {
  const reply = await requestRendererReply<AgentChatFocusReply>(mainWindow, {
    requestChannel: 'ui:focusAgentChat',
    replyChannel: 'ui:agentChatFocusReply',
    payload: target,
    timeoutMs: AGENT_CHAT_FOCUS_TIMEOUT_MS,
    timeoutError: 'agent_chat_focus_timeout'
  })
  if (!reply.ok) {
    return { ok: false, failure: reply.failure }
  }
  focusExistingMainWindow({
    app,
    getWindow: () => mainWindow,
    // Reveal only the answering window; never construct a replacement.
    canOpenWindow: () => false,
    openWindow: () => mainWindow
  })
  return { ok: true, where: reply.where, tabId: reply.tabId, reopened: reply.reopened }
}
