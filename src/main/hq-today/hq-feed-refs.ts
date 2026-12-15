// Custom build (pulse-main-stalls, 15.12): a cheap stamp of a repo's branch refs, so HQ's feed runs
// `git log --branches` only for repos whose branches moved. Reads files, never runs git.
import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/** The repo's shared git dir: `.git` itself, or for a linked worktree the dir its `commondir` names. */
export async function commonGitDir(repoPath: string): Promise<string | null> {
  const dotGit = join(repoPath, '.git')
  const info = await stat(dotGit)
  if (info.isDirectory()) {
    return dotGit
  }
  const pointer = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'))?.[1]?.trim()
  if (!pointer) {
    return null
  }
  const gitDir = resolve(repoPath, pointer)
  const common = await readFile(join(gitDir, 'commondir'), 'utf8').catch(() => null)
  return common ? resolve(gitDir, common.trim()) : gitDir
}

/**
 * Changes whenever a branch is created, moved or deleted: every loose ref under refs/heads and
 * packed-refs, by name, mtime and size. null when the layout is unknown (reftable, no .git) —
 * the caller then reads the log as before.
 */
export async function readBranchRefsStamp(repoPath: string): Promise<string | null> {
  try {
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
    const gitDir = await commonGitDir(repoPath)
    const info = gitDir ? await stat(join(gitDir, 'config')) : null
    return info ? `${info.mtimeMs}:${info.size}` : null
  } catch {
    return null
  }
}
