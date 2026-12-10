// Custom build (hx-work-mirror): keeps a watch on HQ/runs so an edited plan refreshes its card.
// The watch is remembered only once it stands: a missing folder or a failed watch is retried by the
// next call (the next pulse signal).
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'

export type RunsWatcherDeps = {
  hqPath: () => string | undefined | null
  onChange: () => void
  exists?: (path: string) => boolean
  watchDir?: (path: string, onChange: () => void) => FSWatcher
}

export function createRunsWatcher(deps: RunsWatcherDeps): () => void {
  const exists = deps.exists ?? existsSync
  const watchDir = deps.watchDir ?? ((path, onChange) => watch(path, onChange))
  let watched: string | null = null
  let watcher: FSWatcher | null = null
  const drop = (): void => {
    watcher?.close()
    watcher = null
    watched = null
  }
  return () => {
    const hq = deps.hqPath()?.trim()
    const runs = hq ? join(hq, 'runs') : null
    if (runs !== null && runs === watched) {
      return
    }
    drop()
    if (!runs || !exists(runs)) {
      return
    }
    try {
      const next = watchDir(runs, deps.onChange)
      next.on('error', () => {
        if (watcher === next) {
          drop()
        } else {
          next.close()
        }
      })
      watcher = next
      watched = runs
    } catch {
      drop()
    }
  }
}
