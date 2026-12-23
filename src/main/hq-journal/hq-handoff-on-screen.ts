// Custom build (handoff-on-screen, T24, owner 23.12): a chat on screen handed its work to a new one — the
// window shows the new chat in its place. A chat nobody looks at hands on behind, as before. No electron
// import here: the background process bundles this folder too.
import type { ChatTabsPart } from '../runtime/session-tabs/chat/chat-tabs-part'
import { hqShownChats } from '../hq-sessions/hq-shown-chats'

export type HandoffOnScreenDeps = {
  shown: (sessionId: string) => boolean
  worktreeOf: (sessionId: string) => string | null
  /** The window decides last: it may have moved on, or the owner may be typing in the old chat. */
  show: (worktreeId: string, sessionId: string, inPlaceOf: string) => Promise<unknown>
}

export function showHandoffSuccessor(deps: HandoffOnScreenDeps, from: string, to: string): void {
  if (!deps.shown(from)) {
    return
  }
  const worktreeId = deps.worktreeOf(to)
  if (!worktreeId) {
    return
  }
  const failed = (error: unknown): void =>
    console.warn('[hq-handoff] the new chat stays behind:', error)
  // Why caught both ways: the handoff is already written and must not fail over the screen.
  try {
    deps.show(worktreeId, to, from).catch(failed)
  } catch (error) {
    failed(error)
  }
}

export function handoffOnScreen(
  runtime: { parts: { chats: Pick<ChatTabsPart, 'focusAgentChatInHostWindow'> } },
  worktreeOf: HandoffOnScreenDeps['worktreeOf']
): (from: string, to: string) => void {
  const deps: HandoffOnScreenDeps = {
    shown: (sessionId) => hqShownChats.has(sessionId),
    worktreeOf,
    show: (...ask) => runtime.parts.chats.focusAgentChatInHostWindow(...ask)
  }
  return (from, to) => showHandoffSuccessor(deps, from, to)
}
