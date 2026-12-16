// Custom build (native-chat-titles): transcript lookup for title requests that carry no path.
import type { AiVaultSessionTitleRequest } from '../../shared/ai-vault/contracts/ai-vault-session-title'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import { findClaudeSessionFileByCwd } from '../native-chat/transcript-discovery/claude-transcript-roots'
import { readSettledConfirmedRunningWslDistroList } from '../wsl/discovery/wsl-settled-running-distros'

const MAX_REMEMBERED_PATHS = 500
const MAX_REMEMBERED_MISSES = 2_000
const FIRST_MISS_RETRY_MS = 5_000
const MAX_MISS_RETRY_MS = 10 * 60_000

export type TitleTranscriptLookupOptions = {
  /** Host-syntax launch directory of the session; Claude probes its project bucket first. */
  cwd?: string
}

type Miss = { retryAt: number; delayMs: number }

/** On Windows a Claude sweep also searches running WSL distros; an unconfirmed list proves nothing. */
async function wslTierConfirmed(): Promise<boolean> {
  return (
    process.platform !== 'win32' ||
    (await readSettledConfirmedRunningWslDistroList()).status === 'confirmed'
  )
}

/**
 * Remembers where each session's transcript is, and when a miss may be retried: a miss costs a sweep
 * of every project folder, and tabs ask again every second or so.
 */
export function createTitleTranscriptPathResolver(
  deps: { now?: () => number; wslConfirmed?: () => Promise<boolean> } = {}
) {
  const now = deps.now ?? Date.now
  const wslConfirmed = deps.wslConfirmed ?? wslTierConfirmed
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
    let sweeping = false
    try {
      signal?.throwIfAborted()
      const miss = misses.get(key)
      let path: string | null
      if (miss && now() < miss.retryAt) {
        // Backing off: only a cheap probe of the session's own project folder may still find it.
        path =
          request.agent === 'claude' && cwd
            ? await findClaudeSessionFileByCwd(request.sessionId, cwd, signal)
            : null
      } else {
        sweeping = true
        // Claude is strict, so an I/O error throws instead of passing for absence; the other roots are
        // still searched first. Other agents keep the lenient lookup they had before.
        path = await resolveSessionFilePath(
          request.agent,
          request.sessionId,
          {
            ...(request.agent === 'claude' ? { strictErrors: true, deferStrictErrors: true } : {}),
            ...(cwd ? { cwd } : {})
          },
          signal
        )
        if (!path) {
          // Only a scan that finished proves absence; a throw (aborted, incomplete) is not a miss.
          // A Claude sweep that could not see which WSL distros run is incomplete, not a miss.
          const incomplete = request.agent === 'claude' && !(await wslConfirmed())
          // Checked right before the cache update: a cancelled poll must not delay the next one.
          signal?.throwIfAborted()
          recordMiss(key, incomplete)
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
