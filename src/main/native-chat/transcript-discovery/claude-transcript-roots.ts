import { realpath } from 'node:fs/promises'
import { claudeProfileHistoryDirs } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { isWslUncPath, normalizeWindowsTranscriptPath } from '../../../shared/file-access/wsl-paths'
import { claudeProjectsHostDirs, uniqueDirs } from '../../ai-vault/discovery/session-scanner-roots'
import { findClaudeSessionFile } from './session-file-resolver-claude-probe'

export type ClaudeTranscriptRoot = {
  /** The root as the disk probe spells it; returned transcript paths start with this. */
  spelling: string
  /** Realpath of the root (its own spelling for WSL or an unreadable root), the identity of the directory. */
  key: string
}

/** Either spelling of a WSL share (plain or `?\UNC` namespaced UNC); realpath on one could wake a stopped distro. */
export function isClaudeWslRoot(dir: string): boolean {
  return isWslUncPath(normalizeWindowsTranscriptPath(dir))
}

/** The realpath key of a root; WSL roots and roots that cannot be resolved keep their own spelling. */
export async function claudeRootKey(dir: string): Promise<string> {
  return isClaudeWslRoot(dir) ? dir : realpath(dir).catch(() => dir)
}

// Custom build (native-chat-titles): several account roots are symlinks to one projects dir; a miss swept it once per alias.
/** Shared discovery roots in preference order, one per real directory (the first spelling wins). */
export async function claudeTranscriptRoots(): Promise<ClaudeTranscriptRoot[]> {
  // Read shared discovery roots per call; preference order prevents cross-account matches.
  const dirs = uniqueDirs([...claudeProjectsHostDirs(), ...claudeProfileHistoryDirs('projects')])
  const keys = await Promise.all(dirs.map(claudeRootKey))
  const seen = new Set<string>()
  const roots: ClaudeTranscriptRoot[] = []
  for (const [index, spelling] of dirs.entries()) {
    const key = keys[index]!
    if (!seen.has(key)) {
      seen.add(key)
      roots.push({ spelling, key })
    }
  }
  return roots
}

/** Probe only the cwd's project bucket in each Claude root: no directory sweep, no account or WSL tier. */
export async function findClaudeSessionFileByCwd(
  sessionId: string,
  cwd: string,
  signal?: AbortSignal
): Promise<string | null> {
  const trimmedId = sessionId.trim()
  if (!trimmedId) {
    return null
  }
  for (const root of await claudeTranscriptRoots()) {
    if (isClaudeWslRoot(root.spelling)) {
      continue
    }
    const hit = await findClaudeSessionFile(root.spelling, trimmedId, {
      cwd,
      signal,
      hintOnly: true
    })
    if (hit) {
      return hit
    }
  }
  signal?.throwIfAborted()
  return null
}
