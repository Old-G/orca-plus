// Custom build (scan-reconcile-cold): committed stats of one directory's files in one range read.
import { dirname, sep } from 'node:path'
import type { SessionCommittedStat } from '../../ai-vault/discovery/session-discovery-stat-cache'
import type { SqliteRow } from '../../sqlite/sqlite-statement'

/** Same row filter as the per-path committed stat read, over a key range instead of one key. */
export const COMMITTED_STATS_IN_SQL = `SELECT path, mtime_ms, size_bytes, CAST(dev AS REAL) AS dev, CAST(ino AS REAL) AS ino
  FROM files
  WHERE path > ? AND path < ? AND state = 'current' AND size_bytes IS NOT NULL
    AND byte_offset = size_bytes`

/**
 * Bounds of every path under `dir`: they sort between "<dir><sep>" and "<dir>" followed by the
 * character after the separator, so the primary key index serves the range.
 */
export function committedStatsRange(dir: string): [string, string] {
  const prefix = dir.endsWith(sep) ? dir : dir + sep
  return [prefix, prefix.slice(0, -1) + String.fromCharCode(sep.charCodeAt(0) + 1)]
}

/** Keeps the direct children of `dir`; deeper descendants belong to their own directory. */
export function committedStatsOfChildren(
  dir: string,
  rows: readonly SqliteRow[]
): Map<string, SessionCommittedStat> {
  const stats = new Map<string, SessionCommittedStat>()
  for (const row of rows) {
    if (
      typeof row.path !== 'string' ||
      typeof row.mtime_ms !== 'number' ||
      typeof row.size_bytes !== 'number' ||
      dirname(row.path) !== dir
    ) {
      continue
    }
    stats.set(row.path, {
      mtimeMs: row.mtime_ms,
      sizeBytes: row.size_bytes,
      identity:
        typeof row.dev === 'number' && typeof row.ino === 'number'
          ? { dev: row.dev, ino: row.ino }
          : null
    })
  }
  return stats
}
