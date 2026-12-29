// Custom build (claude-limit-guard): where the agents a switch would continue run, for the switch itself.
let foldersNow: () => Promise<string[]> = async () => []

/** Folders of this machine whose stopped Claude agents continue after a switch nobody asked for. */
export function claudeStoppedFoldersNow(): Promise<string[]> {
  return foldersNow()
}

export function publishClaudeStoppedFolders(list: () => Promise<string[]>): void {
  foldersNow = list
}
