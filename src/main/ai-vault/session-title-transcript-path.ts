// Custom build (native-chat-titles): transcript lookup for title requests that carry no path.
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { AiVaultSessionTitleRequest } from '../../shared/ai-vault/contracts/ai-vault-session-title'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import {
  claudeTranscriptRoots,
  findClaudeSessionFileByCwd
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

/** The Claude transcript the search index lists, re-spelled under its most preferred root; null if none is valid. */
async function claudeIndexedTranscript(
  sessionId: string,
  indexed: (sessionId: string, fileName: string) => string[]
): Promise<string | null> {
  if (!isSafeClaudeSessionId(sessionId)) {
    return null
  }
  const fileName = `${sessionId}.jsonl`
  const candidates = indexed(sessionId, fileName)
  if (candidates.length === 0) {
    return null
  }
  const roots = (await claudeTranscriptRoots()).filter((root) => !isWslUncPath(root.spelling))
  let best: { rank: number; bucket: string; spelling: string } | null = null
  for (const candidate of candidates) {
    const bucketDir = dirname(candidate)
    const root = dirname(bucketDir)
    let rank = roots.findIndex((entry) => entry.spelling === root)
    if (rank < 0) {
      const key = await realpath(root).catch(() => null)
      rank = key === null ? -1 : roots.findIndex((entry) => entry.key === key)
    }
    if (rank >= 0 && (!best || rank < best.rank)) {
      best = { rank, bucket: basename(bucketDir), spelling: roots[rank]!.spelling }
    }
  }
  if (!best) {
    return null
  }
  const bucketDir = join(best.spelling, best.bucket)
  const file = join(bucketDir, fileName)
  return (await isEntry(bucketDir, 'directory')) && (await isEntry(file, 'file')) ? file : null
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

  const recordMiss = (key: string): void => {
    const delayMs = Math.min(
      (misses.get(key)?.delayMs ?? FIRST_MISS_RETRY_MS / 2) * 2,
      MAX_MISS_RETRY_MS
    )
    misses.delete(key)
    if (misses.size >= MAX_REMEMBERED_MISSES) {
      misses.delete(misses.keys().next().value ?? '')
    }
    misses.set(key, { retryAt: now() + delayMs, delayMs })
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
    try {
      signal?.throwIfAborted()
      if (request.agent === 'claude' && options.indexedTranscriptPaths) {
        const indexedPath = await claudeIndexedTranscript(
          request.sessionId.trim(),
          options.indexedTranscriptPaths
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
            ? await findClaudeSessionFileByCwd(request.sessionId, cwd, signal)
            : null
      } else {
        path = await resolveSessionFilePath(
          request.agent,
          request.sessionId,
          cwd ? { cwd } : {},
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
      return null
    }
  }
}

export const resolveTitleTranscriptPath = createTitleTranscriptPathResolver()
