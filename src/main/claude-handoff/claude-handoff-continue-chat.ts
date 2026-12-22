// Custom build (chat-continue-new, T6 of plan 2026-11-14-lead-models-limits): «Continue in new chat»
// for a long native chat left idle. The window builds the prompt from the chat's saved record, so the
// old chat is never woken to write a handoff file; main starts the successor as a handoff's would.
// Kept apart from the IPC module so the checks are testable without Electron.
import type { ClaudeHandoffLaunchResult } from '../../shared/claude-handoff-file'

const NATIVE_CHAT_TAB = 'structured-agent-session-'
const OPTION_MAX = 200

export type ClaudeContinueChatStart = (args: {
  worktreeId: string
  from: { worktreeId: string; tabId: string }
  prompt: string
  /** The old chat's model as its own runtime reported it (a paired runtime's too). */
  options?: { model: string }
}) => Promise<ClaudeHandoffLaunchResult>

/** The model the window read from the chat's runtime; anything else is left out. */
function reportedModel(value: unknown): { model: string } | undefined {
  const model: unknown = value && typeof value === 'object' ? Reflect.get(value, 'model') : null
  return typeof model === 'string' && model.trim() && model.length <= OPTION_MAX
    ? { model: model.trim() }
    : undefined
}

/** The IPC handler's body: checks what the window sent and starts one successor per chat at a time. */
export function createClaudeContinueChat(
  start: ClaudeContinueChatStart
): (
  worktreeId: unknown,
  tabId: unknown,
  prompt: unknown,
  options?: unknown
) => Promise<ClaudeHandoffLaunchResult> {
  const starting = new Set<string>()
  return async (worktreeId, tabId, prompt, options) => {
    if (
      typeof worktreeId !== 'string' ||
      !worktreeId ||
      typeof tabId !== 'string' ||
      !tabId.startsWith(NATIVE_CHAT_TAB) ||
      tabId.length === NATIVE_CHAT_TAB.length ||
      typeof prompt !== 'string' ||
      !prompt.trim()
    ) {
      return { ok: false, error: 'This chat cannot be continued in a new chat.' }
    }
    if (starting.has(tabId)) {
      return { ok: false, error: 'The new chat is already starting.' }
    }
    starting.add(tabId)
    try {
      const reported = reportedModel(options)
      return await start({
        worktreeId,
        from: { worktreeId, tabId },
        prompt,
        ...(reported ? { options: reported } : {})
      })
    } finally {
      starting.delete(tabId)
    }
  }
}
