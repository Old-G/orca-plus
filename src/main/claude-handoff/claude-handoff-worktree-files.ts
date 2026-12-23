// Custom build (claude-handoff-launch): the handoff file in a workspace, read where this machine can.
import { readFile, stat } from 'node:fs/promises'
import type { Store } from '../persistence/loading-store/store'
import type { PulseDb } from '../orca-plus/pulse/pulse-db'
import { joinWorktreeRelativePath } from '../runtime/files/paths/runtime-relative-paths'
import { claudeHandoffRelativePath, parseClaudeHandoffFile } from '../../shared/claude-handoff-file'
import { splitWorktreeId } from '../../shared/worktree/id'
import type { ClaudeProfileHandoff } from './claude-handoff-profile-files'

type Repos = Pick<Store, 'getRepo'>
type LaunchedChats = {
  pulseChats: () => Pick<PulseDb['chats'], 'launchedSince' | 'successorSince'>
}

/** The file's path on this machine; null when it lives on an SSH or runtime host. */
function localWorktreeFilePath(
  store: Repos,
  worktreeId: string,
  relativePath: string
): string | null {
  const parsed = splitWorktreeId(worktreeId)
  const repo = parsed ? store.getRepo(parsed.repoId) : undefined
  // Why: a runtime-host workspace lives on another Orca, which reads its own files; an SSH host's
  // file this process cannot read either — unknown, not "absent".
  if (!parsed || !repo || repo.executionHostId?.startsWith('runtime:') || repo.connectionId) {
    return null
  }
  return joinWorktreeRelativePath(parsed.worktreePath, relativePath)
}

export async function readClaudeHandoffWorktreeFile(
  store: Repos,
  worktreeId: string,
  relativePath: string
): Promise<string | null> {
  const path = localWorktreeFilePath(store, worktreeId, relativePath)
  try {
    return path ? await readFile(path, 'utf-8') : null
  } catch {
    return null
  }
}

const NATIVE_CHAT_TAB = 'structured-agent-session-'

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

/** When the workspace's file was written; null when it is absent or another handoff of the session. */
async function handoffModifiedAt(
  path: string,
  handoff: { sessionId: string; created: string }
): Promise<number | null> {
  try {
    const file = parseClaudeHandoffFile(await readFile(path, 'utf-8'), handoff.sessionId)
    if (file && file.created !== handoff.created) {
      return null
    }
    return Math.floor((await stat(path)).mtimeMs)
  } catch {
    return null
  }
}

/**
 * Custom build (claude-handoff-model, owner 14.11): whether the chat started a chat with
 * `orca agent launch` after it wrote its handoff — its own successor. Since the earlier of the file's
 * mtime and its `created`: the agent guesses `created`, often late, and a chat that touches the file
 * after the launch moves its mtime past it. A chat launched after the handoff counts even when it is
 * a worker; one launched before does not. Links are by Orca's chat id, read from the chat's tab.
 * Custom build (T19): `inProfile` — the same handoff in the chat's own Claude folder.
 */
export async function claudeHandoffSuccessorStarted(
  store: Repos,
  runtime: LaunchedChats,
  handoff: { worktreeId: string; sessionId: string; tabId?: string | undefined; created: string },
  inProfile: readonly Pick<ClaudeProfileHandoff, 'created' | 'modifiedAt'>[] = []
): Promise<boolean> {
  const chatId = handoff.tabId?.startsWith(NATIVE_CHAT_TAB)
    ? handoff.tabId.slice(NATIVE_CHAT_TAB.length)
    : null
  const relativePath = claudeHandoffRelativePath(handoff.sessionId)
  const path = relativePath ? localWorktreeFilePath(store, handoff.worktreeId, relativePath) : null
  if (!chatId) {
    return false
  }
  try {
    // Why only the same `created`: an older handoff left in the other place would reach back too far.
    const writtenAt = inProfile
      .filter((file) => file.created === handoff.created)
      .map((file) => file.modifiedAt)
    const inWorktree = path ? await handoffModifiedAt(path, handoff) : null
    if (inWorktree !== null) {
      writtenAt.push(inWorktree)
    }
    // Why a file with another `created` still counts: the chat edited it since; the offer's own bounds it.
    if (writtenAt.length === 0 && inProfile.length === 0 && !(path && (await exists(path)))) {
      return false
    }
    const created = Date.parse(handoff.created)
    const since = Math.min(...writtenAt, ...(Number.isNaN(created) ? [] : [created]))
    const chats = runtime.pulseChats()
    // Custom build (hq-handoff-once, owner 27.11): a chat that continues its own handoff has no launch
    // link — the handoff, recorded first, makes it the same chat going on — so ask the chain as well.
    return (
      chats.launchedSince(chatId, since).length > 0 || chats.successorSince(chatId, since) !== null
    )
  } catch {
    return false
  }
}
