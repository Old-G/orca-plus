// Custom build (native-chat-titles): transcript lookup for title requests that carry no path.
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { AiVaultSessionTitleRequest } from '../../shared/ai-vault/contracts/ai-vault-session-title'
import { isWslUncPath, normalizeWindowsTranscriptPath } from '../../shared/file-access/wsl-paths'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import {
  claudeTranscriptRoots,
  findClaudeSessionFileByCwd,
  type ClaudeTranscriptRoot
} from '../native-chat/transcript-discovery/claude-transcript-roots'
import { isSafeClaudeSessionId } from '../native-chat/transcript-discovery/session-file-resolver-claude-probe'

const MAX_REMEMBERED_PATHS = 500
const MAX_REMEMBERED_MISSES = 2_000
const FIRST_MISS_RETRY_MS = 5_000
const MAX_MISS_RETRY_MS = 10 * 60_000

export type TitleTranscriptLookupOptions = {
  /** Host-syntax launch directory of the session; Claude probes its project bucket first. */
  cwd?: string
  /** Indexed transcript paths of a session, named `fileName` (the search index). */
  indexedTranscriptPaths?: (sessionId: string, fileName: string) => string[]
  /** Claude profile project roots; a scan worker has no account router and passes its parent's. */
  claudeProfileProjectsDirs?: readonly string[]
}

type Miss = { retryAt: number; delayMs: number }

// A sibling-bucket candidate must be a real directory holding a real file, like the disk probe requires.
async function isEntry(path: string, kind: 'file' | 'directory'): Promise<boolean> {
  try {
    const info = await lstat(path)
    return kind === 'file' ? info.isFile() : info.isDirectory()
  } catch {
    return false
  }
}

// Either spelling of a WSL share (`\\\\wsl.localhost\\…`, `\\\\?\\UNC\\wsl.localhost\\…`) stays with the gated resolver.
function isWslPath(path: string): boolean {
  return isWslUncPath(normalizeWindowsTranscriptPath(path))
}

/**
 * The Claude transcript the search index points at, re-spelled under the most preferred root that holds it
 * in an indexed bucket; null if none is valid. Roots ahead of an indexed copy are probed in the same bucket,
 * so a preferred copy the index has not reached yet still wins, and a stale indexed row falls through.
 */
async function claudeIndexedTranscript(
  sessionId: string,
  indexed: (sessionId: string, fileName: string) => string[],
  loadRoots: () => Promise<readonly ClaudeTranscriptRoot[]>
): Promise<string | null> {
  if (!isSafeClaudeSessionId(sessionId)) {
    return null
  }
  const fileName = `${sessionId}.jsonl`
  // A WSL path stays with the gated resolver: touching it here could wake a stopped distro.
  const candidates = indexed(sessionId, fileName).filter((path) => !isWslPath(path))
  if (candidates.length === 0) {
    // No root is resolved for an empty answer: a missing title is asked about every second or so.
    return null
  }
  const hostRoots = (await loadRoots()).filter((root) => !isWslPath(root.spelling))
  let lastRank = -1
  const buckets: string[] = []
  for (const candidate of candidates) {
    const bucketDir = dirname(candidate)
    const root = dirname(bucketDir)
    let rank = hostRoots.findIndex((entry) => entry.spelling === root)
    if (rank < 0) {
      const key = await realpath(root).catch(() => null)
      rank = key === null ? -1 : hostRoots.findIndex((entry) => entry.key === key)
    }
    if (rank >= 0) {
      lastRank = Math.max(lastRank, rank)
      const bucket = basename(bucketDir)
      if (!buckets.includes(bucket)) {
        buckets.push(bucket)
      }
    }
  }
  for (const root of hostRoots.slice(0, lastRank + 1)) {
    for (const bucket of buckets) {
      const bucketDir = join(root.spelling, bucket)
      const file = join(bucketDir, fileName)
      if ((await isEntry(bucketDir, 'directory')) && (await isEntry(file, 'file'))) {
        return file
      }
    }
  }
  return null
}

/**
 * Remembers where each session's transcript is, and when a miss may be retried: a miss costs a sweep
 * of every project folder, and tabs ask again every second or so.
 */
export function createTitleTranscriptPathResolver(deps: { now?: () => number } = {}) {
  const now = deps.now ?? Date.now
  const rememberedPaths = new Map<string, string>()
  const misses = new Map<string, Miss>()

  const remember = (key: string, path: string): void => {
    misses.delete(key)
    if (rememberedPaths.size >= MAX_REMEMBERED_PATHS) {
      rememberedPaths.delete(rememberedPaths.keys().next().value ?? '')
    }
    rememberedPaths.set(key, path)
  }

  const recordMiss = (key: string, incomplete = false): void => {
    const previous = misses.get(key)?.delayMs ?? FIRST_MISS_RETRY_MS / 2
    // A scan that hit an I/O error proved nothing: retry soon, without growing the wait.
    const delayMs = incomplete ? previous : Math.min(previous * 2, MAX_MISS_RETRY_MS)
    const retryAt = now() + (incomplete ? FIRST_MISS_RETRY_MS : delayMs)
    misses.delete(key)
    if (misses.size >= MAX_REMEMBERED_MISSES) {
      misses.delete(misses.keys().next().value ?? '')
    }
    misses.set(key, { retryAt, delayMs })
  }

  /** The session's transcript on this host, or null. A found path is remembered; a miss backs off. */
  return async function resolveTitleTranscriptPath(
    request: AiVaultSessionTitleRequest,
    signal: AbortSignal | undefined,
    options: TitleTranscriptLookupOptions = {}
  ): Promise<string | null> {
    const key = `${request.agent}\0${request.sessionId}`
    const remembered = rememberedPaths.get(key)
    if (remembered) {
      return remembered
    }
    const cwd = options.cwd?.trim() || undefined
    const profileDirs = options.claudeProfileProjectsDirs
    let sweeping = false
    try {
      signal?.throwIfAborted()
      if (request.agent === 'claude' && options.indexedTranscriptPaths) {
        const indexedPath = await claudeIndexedTranscript(
          request.sessionId.trim(),
          options.indexedTranscriptPaths,
          () => claudeTranscriptRoots(profileDirs)
        )
        if (indexedPath) {
          remember(key, indexedPath)
          return indexedPath
        }
      }
      const miss = misses.get(key)
      let path: string | null
      if (miss && now() < miss.retryAt) {
        // Backing off: only a cheap probe of the session's own project folder may still find it.
        path =
          request.agent === 'claude' && cwd
            ? await findClaudeSessionFileByCwd(request.sessionId, cwd, signal, profileDirs)
            : null
      } else {
        sweeping = true
        // Strict, so an I/O error throws instead of passing for absence; the other roots are still searched first.
        path = await resolveSessionFilePath(
          request.agent,
          request.sessionId,
          {
            strictErrors: true,
            deferStrictErrors: true,
            ...(cwd ? { cwd } : {}),
            ...(profileDirs ? { claudeProfileProjectsDirs: profileDirs } : {})
          },
          signal
        )
        if (!path) {
          // Only a scan that finished proves absence; a throw (aborted, incomplete) is not a miss.
          signal?.throwIfAborted()
          recordMiss(key)
        }
      }
      if (path) {
        remember(key, path)
      }
      return path
    } catch {
      if (sweeping && !signal?.aborted) {
        recordMiss(key, true)
      }
      return null
    }
  }
}

export const resolveTitleTranscriptPath = createTitleTranscriptPathResolver()
