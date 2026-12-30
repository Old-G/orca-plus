// Custom build (claude-limit-guard): where the agents a switch would continue run, for the switch itself.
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

let foldersNow: (() => Promise<string[]>) | null = null

/** `claudeFoldersToContinue` of the agents stopped now. Throws where nothing keeps that list: a host
 *  without a window (`orcad`) still continues chats, and their folders may hold a paid API key. */
export async function claudeStoppedFoldersNow(): Promise<string[]> {
  if (!foldersNow) {
    throw new Error('This host does not track which Claude chats a switch would continue.')
  }
  return foldersNow()
}

export function publishClaudeStoppedFolders(list: (() => Promise<string[]>) | null): void {
  foldersNow = list
}
