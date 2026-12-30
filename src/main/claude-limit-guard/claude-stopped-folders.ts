// Custom build (claude-limit-guard): where the agents a switch would continue run, for the switch itself.
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { agentSessionPinnedLaunchDirectory } from '../runtime/agent-session/records/agent-session-record-launch-directory'
import {
  claudeLimitStopOnBaseSignIn,
  type ClaudeLimitStoppedAgent
} from '../../shared/claude-limit-guard'

type StoppedChat = { launchDirectory?: string | null; workspaceId: string | null }

export type ClaudeStoppedFolderDeps = {
  terminalWouldRestart: (paneKey: string) => boolean
  /** Undefined once the chat is gone. */
  chat: (sessionId: string) => StoppedChat | undefined
  /** Null for a workspace on another host; throws when it cannot be found. */
  localFolder: (workspaceId: string) => Promise<string | null>
}

/** Folders of this machine that a switch without the owner would continue `stops` in. Throws when it
 *  cannot tell what one of them would run with. */
export async function claudeFoldersToContinue(
  stops: readonly ClaudeLimitStoppedAgent[],
  deps: ClaudeStoppedFolderDeps
): Promise<string[]> {
  const folders = await Promise.all(
    stops
      .filter((stop) => claudeLimitStopOnBaseSignIn(stop) && !stop.denied && !stop.ended)
      .map(async (stop) => {
        if (stop.kind === 'terminal') {
          if (!deps.terminalWouldRestart(stop.key)) {
            return null
          }
          // Why: it starts again with the arguments and environment saved in its pane, unread here.
          throw new Error('A stopped Claude terminal starts again with its own saved arguments.')
        }
        const chat = deps.chat(stop.key)
        if (!chat) {
          return null
        }
        if (chat.launchDirectory) {
          return chat.launchDirectory
        }
        const workspaceId = chat.workspaceId ?? stop.worktreeId
        if (!workspaceId) {
          throw new Error('The folder of a stopped Claude chat is not known.')
        }
        return deps.localFolder(workspaceId)
      })
  )
  return [...new Set(folders.filter((folder) => folder !== null))]
}

/** Folders the chats a switch moves would continue in, on a host with no window to list its stopped
 *  agents. Throws when it cannot tell. */
export async function claudeChatFolders(
  chats: readonly { record?: Pick<AgentSessionRecord, 'launchDirectory' | 'location'> }[],
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
): Promise<string[]> {
  const folders = await Promise.all(
    chats.map(async ({ record }) => {
      if (!record) {
        throw new Error('A stopped Claude terminal starts again with its own saved arguments.')
      }
      const { executionHostId, wslDistro, workspaceId } = record.location
      if (executionHostId !== LOCAL_EXECUTION_HOST_ID || wslDistro !== null) {
        throw new Error('The folder of a stopped Claude chat is not on this machine.')
      }
      return agentSessionPinnedLaunchDirectory(record) ?? (await resolveWorkspacePath(workspaceId))
    })
  )
  return [...new Set(folders)]
}

let foldersNow: () => Promise<string[]> = async () => []

/** `claudeFoldersToContinue` of the agents stopped now. */
export function claudeStoppedFoldersNow(): Promise<string[]> {
  return foldersNow()
}

export function publishClaudeStoppedFolders(list: () => Promise<string[]>): void {
  foldersNow = list
}
