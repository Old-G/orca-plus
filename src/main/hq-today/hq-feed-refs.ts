// Custom build (pulse-main-stalls, 15.12): a cheap stamp of a repo's branch refs, so HQ's feed runs
// `git log --branches` only for repos whose branches moved. Reads files, never runs git.
import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
// Why: the shared reader also follows a worktree pointer written by Windows git on a WSL share.
import { blockedWslDistroForPath } from '../wsl/filesystem/wsl-path-blocked-distro'
import { resolveGitCommonDirectory as commonGitDir } from '../../shared/git/metadata/git-common-directory'

/**
 * Changes whenever a branch is created, moved or deleted: every loose ref under refs/heads and
 * packed-refs, by name, mtime and size. null when the layout is unknown (reftable, no .git) —
 * the caller then reads the log as before.
 */
export async function readBranchRefsStamp(repoPath: string): Promise<string | null> {
  try {
    // Why: a stat on a stopped WSL distro's share boots it; null = cannot tell.
    if (await blockedWslDistroForPath(repoPath)) {
      return null
    }
    const gitDir = await commonGitDir(repoPath)
    if (!gitDir) {
      return null
    }
    const heads = join(gitDir, 'refs', 'heads')
    const entries = await readdir(heads, { recursive: true, withFileTypes: true })
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
    const packed = join(gitDir, 'packed-refs')
    const lines = await Promise.all(
      [packed, ...files].map(async (path) => {
        const info = await stat(path).catch(() => null)
        return `${path}\t${info ? `${info.mtimeMs}:${info.size}` : '-'}`
      })
    )
    return createHash('sha1').update(lines.sort().join('\n')).digest('hex')
  } catch {
    return null
  }
}

/** The shared git config file's mtime and size; null when it cannot be read. */
export async function readGitConfigStamp(repoPath: string): Promise<string | null> {
  try {
    if (await blockedWslDistroForPath(repoPath)) {
      return null
    }
    const gitDir = await commonGitDir(repoPath)
    const info = gitDir ? await stat(join(gitDir, 'config')) : null
    return info ? `${info.mtimeMs}:${info.size}` : null
  } catch {
    return null
  }
}
