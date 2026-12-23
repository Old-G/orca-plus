// Custom build (claude-handoff-launch, T19): where a chat's handoff may lie on this machine — its own
// workspace, its project's others, and the Claude folder the chat ran in.
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { claudeChatLaunchHome } from '../claude-limit-guard/claude-chat-launch-homes'
import { getRepoMainWorktreeId, splitWorktreeId } from '../../shared/worktree/id'
import { nativeChatSessionId } from './claude-handoff-close-chat'
import {
  claudeProfileHomesOf,
  readClaudeProfileHandoffs,
  type ClaudeProfileHandoff
} from './claude-handoff-profile-files'
import { claudeHandoffSuccessorStarted } from './claude-handoff-worktree-files'

export type ClaudeHandoffSources = {
  /** The gate marker and the Claude folders are this machine's, so only a local workspace has them. */
  isLocalWorktree: (worktreeId: string) => boolean
  siblingWorktrees: (worktreeId: string) => string[]
  readProfileHandoffs: (
    worktreeId: string,
    sessionId: string,
    tabId: string | undefined
  ) => Promise<ClaudeProfileHandoff[]>
  successorStarted: (handoff: {
    worktreeId: string
    sessionId: string
    tabId?: string | undefined
    created: string
  }) => Promise<boolean>
}

export function createClaudeHandoffSources(
  store: Pick<Store, 'getRepo' | 'getAllWorktreeMeta'>,
  runtime: Pick<OrcaRuntimeService, 'openedAgentSessionRecordStore' | 'pulseChats'>,
  launchHome: (sessionId: string) => string | undefined = claudeChatLaunchHome
): ClaudeHandoffSources {
  const repoOf = (worktreeId: string) => {
    const repoId = splitWorktreeId(worktreeId)?.repoId
    return repoId ? store.getRepo(repoId) : undefined
  }
  const isLocalWorktree = (worktreeId: string): boolean => {
    const repo = repoOf(worktreeId)
    return Boolean(repo && !repo.connectionId && !repo.executionHostId?.startsWith('runtime:'))
  }
  const siblingWorktrees = (worktreeId: string): string[] => {
    const repo = repoOf(worktreeId)
    if (!repo) {
      return []
    }
    const known = Object.keys(store.getAllWorktreeMeta()).filter(
      (id) => splitWorktreeId(id)?.repoId === repo.id
    )
    // Why the main one by hand: a checkout nobody renamed or pinned has no saved meta.
    return [...new Set([getRepoMainWorktreeId(repo), ...known])].filter((id) => id !== worktreeId)
  }
  const readProfileHandoffs: ClaudeHandoffSources['readProfileHandoffs'] = async (
    worktreeId,
    sessionId,
    tabId
  ) => {
    const chatId = nativeChatSessionId(tabId)
    if (!chatId || !isLocalWorktree(worktreeId)) {
      return []
    }
    const record = runtime.openedAgentSessionRecordStore()?.getRecord(chatId)
    return readClaudeProfileHandoffs({
      homes: claudeProfileHomesOf(record, launchHome(chatId)),
      sessionId,
      worktreeIds: [worktreeId, ...siblingWorktrees(worktreeId)]
    })
  }
  return {
    isLocalWorktree,
    siblingWorktrees,
    readProfileHandoffs,
    successorStarted: async (handoff) =>
      claudeHandoffSuccessorStarted(
        store,
        runtime,
        handoff,
        await readProfileHandoffs(handoff.worktreeId, handoff.sessionId, handoff.tabId).catch(
          () => []
        )
      )
  }
}
