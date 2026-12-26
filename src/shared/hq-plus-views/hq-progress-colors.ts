// Custom build (P4): which colour a project's line wears.
import { overviewHue } from '../hq-overview'

export const HQ_PROGRESS_LINES = 5

/** By the project's key, not its place: the list is sorted by urgency and moves. Neighbours by hash step aside. */
export function hqProgressLines(keys: readonly string[]): Map<string, number> {
  const lines = new Map<string, number>()
  let free = new Set<number>()
  for (const key of keys.toSorted()) {
    if (free.size === 0) {
      free = new Set(Array.from({ length: HQ_PROGRESS_LINES }, (_, line) => line))
    }
    let line = overviewHue(key, HQ_PROGRESS_LINES)
    while (!free.has(line)) {
      line = (line + 1) % HQ_PROGRESS_LINES
    }
    free.delete(line)
    lines.set(key, line)
  }
  return lines
}
