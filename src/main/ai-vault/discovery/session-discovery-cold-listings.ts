// Custom build (scan-reconcile-cold): replays quiet directories without listing them each pass.
import type { Dirent } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SessionDiscoveredFile } from './session-discovery-stat-cache'

type DiscoveredFile = SessionDiscoveredFile['file']

/** Files of a cold directory are restat about this often, spread by path so passes stay level. */
export const COLD_DIRECTORY_RESTAT_PERIOD_MS = 5 * 60_000
/** A cold directory is listed again about this often even though its mtime has not moved. */
export const COLD_DIRECTORY_RELIST_PERIOD_MS = 60 * 60_000
// Same guard as the stat cache: a change this close to the probe may share the probed mtime.
const COLD_DIRECTORY_MTIME_GUARD_MS = 2_000

type ColdListing = {
  mtimeMs: number
  entries: readonly Dirent[]
  /** The stat each file had when the directory was last listed or restat, keyed by full path. */
  files: Map<string, DiscoveredFile>
  listedAt: number
  restatAt: number
}

type Candidate = ColdListing & { valid: boolean }

/**
 * A directory is cold after a complete pass listed it with a settled mtime and every file it
 * yielded was quiet. Later passes probe only its mtime: unchanged, the recorded listing and stats
 * are replayed with no readdir, no file stat and no database read. A create, delete or rename
 * moves the mtime and the directory is listed again in that pass. An append to an existing file
 * leaves the mtime alone, so the files of a cold directory are restat on their own period; a file
 * that turns out fresh makes the directory hot, and hot directories take the normal walk.
 */
export class SessionDiscoveryColdListings {
  private readonly listings = new Map<string, ColdListing>()
  /** Directories replayed this pass; true when their files are restat instead of replayed. */
  private readonly replaying = new Map<string, boolean>()
  /** Listings recorded this pass; an aborted pass never commits them. */
  private readonly candidates = new Map<string, Candidate>()
  private readonly visited = new Set<string>()
  private quietBeforeMs = Number.NEGATIVE_INFINITY
  private nowMs = 0

  get size(): number {
    return this.listings.size
  }

  beginPass(nowMs: number, quietBeforeMs: number): void {
    this.nowMs = nowMs
    this.quietBeforeMs = quietBeforeMs
    this.replaying.clear()
    this.candidates.clear()
    this.visited.clear()
  }

  /** Call only after a completed pass; directories it never reached lose their listing. */
  endPass(): void {
    for (const path of this.listings.keys()) {
      if (!this.visited.has(path)) {
        this.listings.delete(path)
      }
    }
    for (const [path, candidate] of this.candidates) {
      if (candidate.valid) {
        const { valid: _valid, ...listing } = candidate
        this.listings.set(path, listing)
      } else {
        this.listings.delete(path)
      }
    }
    this.replaying.clear()
    this.candidates.clear()
    this.visited.clear()
  }

  /** The recorded listing when the directory's current mtime still matches it; null mtime = stat failed. */
  replay(path: string, mtimeMs: number | null): readonly Dirent[] | undefined {
    path = directoryKey(path)
    const listing = this.listings.get(path)
    if (!listing) {
      return undefined
    }
    if (
      mtimeMs !== listing.mtimeMs ||
      periodDue(path, listing.listedAt, this.nowMs, COLD_DIRECTORY_RELIST_PERIOD_MS)
    ) {
      // Listed again below; dropping first keeps an aborted pass from replaying a stale listing.
      this.listings.delete(path)
      // Replayed passes never told the stat cache about these files, so restat them all once.
      this.replaying.set(path, true)
      return undefined
    }
    this.visited.add(path)
    const restat = periodDue(path, listing.restatAt, this.nowMs, COLD_DIRECTORY_RESTAT_PERIOD_MS)
    this.replaying.set(path, restat)
    if (restat) {
      this.candidates.set(path, {
        ...listing,
        files: new Map(),
        restatAt: this.nowMs,
        valid: true
      })
    }
    return listing.entries
  }

  /** Record a real listing; `mtimeMs` must be probed before the readdir that produced `entries`. */
  listed(path: string, entries: readonly Dirent[], mtimeMs: number | null): void {
    path = directoryKey(path)
    this.visited.add(path)
    if (mtimeMs === null || this.nowMs - mtimeMs < COLD_DIRECTORY_MTIME_GUARD_MS) {
      this.candidates.delete(path)
      return
    }
    if (this.candidates.has(path)) {
      // A second walk of the same directory in one pass adds its files to the first one's listing.
      return
    }
    this.candidates.set(path, {
      mtimeMs,
      entries,
      files: new Map(),
      listedAt: this.nowMs,
      restatAt: this.nowMs,
      valid: true
    })
  }

  /** True when the file's directory replays and the file must be restat rather than replayed. */
  restats(path: string): boolean {
    return this.replaying.get(dirname(path)) === true
  }

  /** The recorded stat of a file in a directory replayed this pass without restat. */
  replayed(path: string): SessionDiscoveredFile | undefined {
    const dir = dirname(path)
    if (this.replaying.get(dir) !== false) {
      return undefined
    }
    const listing = this.listings.get(dir)
    const file = listing?.files.get(path)
    if (listing && !file && !this.candidates.has(dir)) {
      // Another walk's filter left this file out; its fresh stat joins the listing at the pass end.
      this.candidates.set(dir, { ...listing, files: new Map(listing.files), valid: true })
    }
    return file ? { file } : undefined
  }

  /** Every file a listed or restat directory yields; null means its stat failed. */
  observed(path: string, file: DiscoveredFile | null): void {
    const candidate = this.candidates.get(dirname(path))
    if (!candidate) {
      return
    }
    if (!file || !(file.mtimeMs < this.quietBeforeMs)) {
      candidate.valid = false
      return
    }
    candidate.files.set(path, file)
  }
}

// Keys match dirname() of the file paths the walk joins under a directory, whatever its spelling.
function directoryKey(path: string): string {
  return dirname(join(path, '-'))
}

/** Due once per period, at an offset derived from the path so directories do not come due together. */
function periodDue(path: string, sinceMs: number, nowMs: number, periodMs: number): boolean {
  const phase = pathPhase(path) % periodMs
  return Math.floor((nowMs + phase) / periodMs) > Math.floor((sinceMs + phase) / periodMs)
}

function pathPhase(path: string): number {
  let hash = 2166136261
  for (let index = 0; index < path.length; index += 1) {
    hash = Math.imul(hash ^ path.charCodeAt(index), 16777619)
  }
  return hash >>> 0
}
