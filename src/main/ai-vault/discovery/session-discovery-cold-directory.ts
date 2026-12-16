// Custom build (scan-reconcile-cold): lists one walked directory, replaying it when it is cold.
import type { Dirent } from 'node:fs'
import { wslGatedReaddir } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  DIRECTORY_MTIME_GRANULARITY_MS,
  type SessionDiscoveryStatCache
} from './session-discovery-stat-cache'
import { directoryMtime } from './session-file-observation'

type Slot = <T>(read: () => Promise<T>) => Promise<T>

/**
 * Native walks with a stat cache probe the directory before listing it: an unchanged cold
 * directory replays its recorded entries with no readdir. Otherwise the directory is listed and,
 * when the stat cache wants a reuse baseline, the probe doubles as one if it is a full mtime tick
 * older than the probe start, since any later change then gets a different mtime.
 */
export async function listSessionDirectory(args: {
  path: string
  native: boolean
  statCache: SessionDiscoveryStatCache | undefined
  slot: Slot
  signal?: AbortSignal
}): Promise<Dirent[]> {
  const { path, statCache, slot, signal } = args
  const probeStartedAt = Date.now()
  const probedMtimeMs =
    args.native && statCache ? await slot(() => directoryMtime(path, signal)) : undefined
  // A complete restat (sweep or a wait for a current index) reads everything from disk.
  if (probedMtimeMs !== undefined && statCache?.isReusing) {
    const replayed = statCache.cold.replay(path, probedMtimeMs)
    if (replayed) {
      // Replayed files reuse no committed rows, so the directory needs no reuse baseline.
      return replayed as Dirent[]
    }
  }
  const entries = await slot(() => wslGatedReaddir(path, 'scan', signal))
  if (!statCache) {
    return entries
  }
  if (probedMtimeMs !== undefined) {
    statCache.cold.listed(path, entries, probedMtimeMs)
  }
  if (!statCache.wantsDirectoryMtime(path, entries)) {
    statCache.observeDirectory(path, null)
    return entries
  }
  const mtimeMs =
    typeof probedMtimeMs === 'number' &&
    probeStartedAt - probedMtimeMs >= DIRECTORY_MTIME_GRANULARITY_MS
      ? probedMtimeMs
      : await slot(() => directoryMtime(path, signal))
  statCache.observeDirectory(path, mtimeMs)
  return entries
}
