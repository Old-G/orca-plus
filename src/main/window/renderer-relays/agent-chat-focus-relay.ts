// Custom build (agent-focus): asks the window to show one chat, then raises the window.
import type {
  AgentChatFocusOutcome,
  AgentChatFocusReply,
  AgentChatFocusTarget
} from '../../../shared/agent-conversations/agent-chat-focus'
import { fullAppWindows } from '../app-window-registry'
import { requestRendererReply } from './renderer-reply-request'
import type { RendererRelayWindow, RendererReplySource } from './renderer-reply-source'

// A chat that comes back from History waits on the host's reveal and the tab refresh, 5 s each.
const AGENT_CHAT_FOCUS_TIMEOUT_MS = 20_000

function askWindow(
  window: RendererRelayWindow,
  target: AgentChatFocusTarget,
  replySource: RendererReplySource
): Promise<AgentChatFocusReply> {
  return requestRendererReply<AgentChatFocusReply>(window, {
    requestChannel: 'ui:focusAgentChat',
    replyChannel: 'ui:agentChatFocusReply',
    replySource,
    payload: target,
    timeoutMs: AGENT_CHAT_FOCUS_TIMEOUT_MS,
    timeoutError: 'agent_chat_focus_timeout'
  })
}

/** Custom build (handoff-on-screen, T24): each window that shows `inPlaceOf` shows the chat instead; none
 *  is raised, since nobody asked for it by hand. Every window, as HQ shows any workspace's chat. */
export async function showAgentChatInPlace(
  target: AgentChatFocusTarget,
  replySource: RendererReplySource
): Promise<AgentChatFocusOutcome> {
  const replies = await Promise.all(
    fullAppWindows().map(({ window }) => askWindow(window, target, replySource).catch(() => null))
  )
  const shown = replies.find((reply) => reply?.ok === true)
  return shown?.ok
    ? { ok: true, where: shown.where, tabId: shown.tabId, reopened: shown.reopened }
    : { ok: false, failure: 'superseded' }
}

/** Shows the chat in the window, then raises the window; rejects when the window cannot answer. */
export async function focusAgentChatInWindow(
  mainWindow: RendererRelayWindow,
  target: AgentChatFocusTarget,
  replySource: RendererReplySource,
  raiseWindow: () => void
): Promise<AgentChatFocusOutcome> {
  const reply = await askWindow(mainWindow, target, replySource)
  if (!reply.ok) {
    return { ok: false, failure: reply.failure }
  }
  raiseWindow()
  return { ok: true, where: reply.where, tabId: reply.tabId, reopened: reply.reopened }
}
