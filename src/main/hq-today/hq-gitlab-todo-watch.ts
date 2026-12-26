// Custom build (hq-ledger-sources): when the GitLab To-Do reader (hq-gitlab-todo-reader) runs.
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'
import { createDebouncedSingleFlight } from '../orca-plus/debounced-single-flight'
import {
  runHqGitLabTodoReader,
  type HqGitLabTodoDeps,
  type HqGitLabTodoState
} from './hq-gitlab-todo-reader'
import { hqReaderInterval } from './hq-reader-interval'
import { hqReaderPass, hqReadRetry, type HqReaderHealth } from './hq-reader-outage'

export const HQ_GITLAB_TODO_POLL_MS = 2 * 60_000
const FIRST_POLL_MS = 45_000

export function startHqGitLabTodoReader(
  deps: HqGitLabTodoDeps,
  health: HqReaderHealth
): { stop: () => void } {
  let state: HqGitLabTodoState = { cursor: 0 }
  let stopped = false
  const flight = createDebouncedSingleFlight(
    async () => {
      if (deps.enabled() && claudeBackgroundAllows('GitLab todos')) {
        const retry = hqReadRetry(() => !stopped)
        await hqReaderPass(
          health,
          async () => {
            state = await runHqGitLabTodoReader(
              { ...deps, listPending: retry(deps.listPending), owner: retry(deps.owner) },
              state
            )
          },
          () => stopped
        )
      }
    },
    health.failed,
    FIRST_POLL_MS
  )
  const stopInterval = hqReaderInterval(() => void flight.runNow(), HQ_GITLAB_TODO_POLL_MS)
  flight.schedule()
  return {
    stop: () => {
      stopped = true
      stopInterval()
      flight.dispose()
    }
  }
}
