// Custom build (hq-pulse-mirror): follows pulse writes into HQ's decisions/ and people/.
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import { runProcess } from '@orca/process-host'
import { onPulseChanged } from '../orca-plus/pulse/pulse-change-events'
import { PulseDb, pulseDbPath } from '../orca-plus/pulse/pulse-db'
import { createHqPulseMirror } from './hq-pulse-mirror'

const GIT_TIMEOUT_MS = 60_000

export function registerHqPulseMirror(store: Store): void {
  const path = pulseDbPath(app.getPath('userData'))
  let db: PulseDb | null = null
  const mirror = createHqPulseMirror({
    hqPath: () => store.getSettings().hqPath ?? null,
    // Why: the mirror follows the database; it never creates one for a user who has none.
    openDb: () => {
      if (!db && existsSync(path)) {
        db = new PulseDb(path)
      }
      return db
    },
    git: async (args, cwd) => {
      const result = await runProcess({ program: 'git', args, cwd, timeoutMs: GIT_TIMEOUT_MS })
      return { code: result.code, stdout: result.stdout, stderr: result.stderr }
    },
    log: (message) => console.log('[hq-pulse-mirror]', message)
  })
  onPulseChanged(() => mirror.schedule())
  // Why: a plan edited in HQ/runs is no pulse write; without a watch its card would stay stale.
  let watched: string | null = null
  let watcher: FSWatcher | null = null
  const watchRuns = (): void => {
    const hq = store.getSettings().hqPath?.trim()
    const runs = hq ? join(hq, 'runs') : null
    if (runs === watched) {
      return
    }
    watcher?.close()
    watcher = null
    watched = runs
    if (runs && existsSync(runs)) {
      try {
        watcher = watch(runs, () => mirror.schedule())
        watcher.on('error', () => watcher?.close())
      } catch {
        watcher = null
      }
    }
  }
  watchRuns()
  // Why: the HQ folder can be set after launch; every pulse write re-checks the watch.
  onPulseChanged(watchRuns)
  // Why: catch up on writes that landed while HQ was unset or the app was closed mid-run.
  mirror.schedule()
}
