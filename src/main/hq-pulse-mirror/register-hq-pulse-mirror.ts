// Custom build (hq-pulse-mirror): follows pulse writes into HQ's decisions/ and people/.
import { existsSync } from 'node:fs'
import type { Store } from '../persistence/loading-store/store'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { runProcess } from '@orca/process-host'
import { onPulseChanged } from '../orca-plus/pulse/pulse-change-events'
import { PulseDb, pulseDbPath } from '../orca-plus/pulse/pulse-db'
import { createHqPulseMirror } from './hq-pulse-mirror'
import { createRunsWatcher } from './runs-watcher'

const GIT_TIMEOUT_MS = 60_000

let registered = false

/** Starts the mirror once per process, with or without a window (HX T2f: headless `orca serve`, desktop or orcad). */
export function registerHqPulseMirror(store: Pick<Store, 'getSettings'>): void {
  if (registered) {
    return
  }
  registered = true
  const path = pulseDbPath(getAppEnvironment().getPath('userData'))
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
  const watchRuns = createRunsWatcher({
    hqPath: () => store.getSettings().hqPath,
    onChange: () => mirror.schedule()
  })
  watchRuns()
  // Why: the HQ folder can be set after launch; every pulse write re-checks the watch.
  onPulseChanged(watchRuns)
  // Why: catch up on writes that landed while HQ was unset or the app was closed mid-run.
  mirror.schedule()
}
