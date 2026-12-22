// Custom build (claude-handoff-launch): where a handoff's successor opens and how the chat that wrote
// it is closed. Kept apart from the IPC module so both rules are testable without Electron.
import type { ClaudeHandoffOffer } from '../../shared/claude-handoff-file'
import { HQ_CHAT_ROLE_SESSION_OPTION, type HqChatRole } from '../../shared/hq-chat-role'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'

const NATIVE_CHAT_TAB = 'structured-agent-session-'

/**
 * Beside the chat that wrote the handoff, not where its file lies: a chat that moved into a worktree
 * mid-session writes its handoff there, and a successor opened in that worktree went unseen while
 * the owner was in the old chat's workspace (01.11: he started a second one by hand). The prompt
 * names the handoff's absolute path, so the new chat finds the work wherever it opens.
 */
export function claudeHandoffSuccessorWorktreeId(offer: ClaudeHandoffOffer): string {
  return offer.tabWorktreeId ?? offer.worktreeId
}

/**
 * Custom build (claude-handoff-model, owner 14.11): what the successor starts with — the model the
 * chat that wrote the handoff runs on, and its role. Without the model the successor took the launch
 * default, and a chat on Opus handed over to Fable. Only what the old chat's record holds.
 * Why not its effort (owner 22.12): that is the old chat's last pick, or a Max set by hand once, and
 * every chat of a chain kept it. A new chat starts at the effort set in Settings.
 */
export function claudeHandoffSuccessorSessionOptions(
  oldOptions: Readonly<Record<string, string>> | undefined,
  role: HqChatRole | null
): Record<string, string> | undefined {
  const model = oldOptions?.model?.trim()
  const options = {
    ...(model ? { model } : {}),
    ...(role ? { [HQ_CHAT_ROLE_SESSION_OPTION]: role } : {})
  }
  return Object.keys(options).length > 0 ? options : undefined
}

export type ClaudeHandoffCloseDeps = {
  /** The runtime's close, as the tab's ×; throws when the runtime does not know the tab. */
  closeInRuntime: (worktreeSelector: string, tabId: string) => Promise<unknown>
  /** Asks Orca's window to close the tab itself; false when no window is open. */
  closeInWindow: (tabId: string) => boolean
  log: (message: string) => void
}

export type ClaudeHandoffCloseOutcome = 'not-a-chat' | 'runtime' | 'window' | 'failed'

/**
 * Closes the chat that wrote the handoff once its successor started, so it stays reopenable from
 * History. The runtime knows only the tabs Orca's window has published since it started; for any
 * other (01.11: «tab_not_found», the old chat left open and continued by hand, twice) the window,
 * which holds every tab, closes it the way chat cleanup does.
 */
export async function closeClaudeHandedOffChat(
  deps: ClaudeHandoffCloseDeps,
  offer: Pick<ClaudeHandoffOffer, 'worktreeId' | 'tabId' | 'tabWorktreeId'>,
  launchedTabId: string | undefined
): Promise<ClaudeHandoffCloseOutcome> {
  if (!offer.tabId?.startsWith(NATIVE_CHAT_TAB) || offer.tabId === launchedTabId) {
    return 'not-a-chat'
  }
  try {
    await deps.closeInRuntime(`id:${offer.tabWorktreeId ?? offer.worktreeId}`, offer.tabId)
    return 'runtime'
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    if (deps.closeInWindow(offer.tabId)) {
      deps.log(`the runtime could not close the handed-off chat (${why}); the window closes it`)
      return 'window'
    }
    deps.log(`closing the handed-off chat failed: ${why}`)
    return 'failed'
  }
}

/** The tab the launch opened, so HQ can show the new chat in place; absent from older hosts. */
export function readLaunchedTabId(result: unknown): string | undefined {
  const outcome: unknown =
    result && typeof result === 'object' ? Reflect.get(result, 'outcome') : null
  if (!outcome || typeof outcome !== 'object') {
    return undefined
  }
  const tabId: unknown = Reflect.get(outcome, 'tabId')
  if (typeof tabId === 'string') {
    return tabId
  }
  const paneKey: unknown = Reflect.get(outcome, 'paneKey')
  return typeof paneKey === 'string' ? parsePaneKey(paneKey)?.tabId : undefined
}

// A tab may be a reusable slot. Only legacy launches encode their session in the tab id.
export function handoffReceipt(result: unknown) {
  const field = (obj: unknown, key: string): unknown =>
    obj && typeof obj === 'object' ? Reflect.get(obj, key) : undefined
  const outcome = field(result, 'outcome')
  const tabId = readLaunchedTabId(result)
  const explicit = field(outcome, 'sessionId')
  const id =
    typeof explicit === 'string' && explicit
      ? explicit
      : tabId?.startsWith(NATIVE_CHAT_TAB)
        ? tabId.slice(NATIVE_CHAT_TAB.length)
        : null
  const receipt = field(field(result, 'prompt'), 'outcome')
  const confirmed =
    receipt === undefined || receipt === 'journaled' || receipt === 'handed-to-terminal'
  return { tabId, sessionId: field(outcome, 'kind') === 'terminal' ? null : id, confirmed }
}
