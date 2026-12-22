// Custom build (approve-short-list, owner 22.12): the branch checked out in the folder a push runs from, read
// from .git without starting git — the gate answers before the command runs.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

function gitFolder(dir: string): string | null {
  const dot = join(dir, '.git')
  try {
    if (statSync(dot).isDirectory()) {
      return dot
    }
    // A worktree's `.git` is a file that names its folder.
    const named = /^gitdir:\s*(.+)$/m.exec(readFileSync(dot, 'utf8'))?.[1].trim()
    return named ? resolve(dir, named) : null
  } catch {
    return null
  }
}

/** Null when the folder, its repo or its branch cannot be read — another machine's path, a detached HEAD. */
export function branchCheckedOutIn(cwd: string | null, folder: string | null): string | null {
  const named = folder?.replace(/^~(?=\/|$)/, homedir()) ?? cwd
  if (!named || (!isAbsolute(named) && !cwd)) {
    return null
  }
  let dir = isAbsolute(named) ? named : resolve(cwd ?? '', named)
  // Why: a folder this command has yet to clone is not part of the repo above it.
  if (!existsSync(dir)) {
    return null
  }
  for (;;) {
    const git = gitFolder(dir)
    if (git) {
      try {
        return (
          /^ref: refs\/heads\/(\S+)$/m.exec(readFileSync(join(git, 'HEAD'), 'utf8'))?.[1] ?? null
        )
      } catch {
        return null
      }
    }
    if (dirname(dir) === dir) {
      return null
    }
    dir = dirname(dir)
  }
}
