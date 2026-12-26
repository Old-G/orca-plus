// Custom build (hq-request-ledger): when the Slack ledger reader (hq-slack-ledger-reader) runs.
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'
import { createDebouncedSingleFlight } from '../orca-plus/debounced-single-flight'
import { hqReaderInterval } from './hq-reader-interval'
import { hqReaderPass, hqReadRetry, type HqReaderHealth } from './hq-reader-outage'
import {
  HQ_SLACK_LEDGER_POLL_MS,
  runHqSlackLedgerReader,
  type HqSlackLedgerDeps,
  type HqSlackLedgerState
} from './hq-slack-ledger-reader'

const FIRST_POLL_MS = 25_000

export function startHqSlackLedgerReader(
  deps: HqSlackLedgerDeps,
  health: HqReaderHealth
): {
  stop: () => void
  delays: () => {
    delays: number[]
    gaps: number[]
    slowest: { seconds: number; id: string } | null
  }
} {
  let state: HqSlackLedgerState = { cursor: 0, delays: [] }
  let stopped = false
  const flight = createDebouncedSingleFlight(
    async () => {
      if (deps.enabled() && claudeBackgroundAllows('Slack ledger')) {
        let current = (): boolean => true
        const live = (): boolean => !stopped && current()
        const retry = hqReadRetry(live)
        await hqReaderPass(
          health,
          async () => {
            state = await runHqSlackLedgerReader(
              {
                ...deps,
                read: (run) =>
                  deps.read((api) => {
                    current = () => api.current?.() !== false
                    return run({ ...api, withOwner: retry(api.withOwner) })
                  })
              },
              state
            )
            if (state.missed) {
              throw state.missed
            }
          },
          () => !live()
        )
        // Why after the pass: a burst is judged on what this pass read. A failure is the shadow's own,
        // not «Slack not read», and keeps the reader going.
        await deps.answers
          ?.judge()
          .catch((error: unknown) => console.warn('[hq-ledger-answers] judge failed:', error))
      }
    },
    health.failed,
    FIRST_POLL_MS
  )
  const stopInterval = hqReaderInterval(() => void flight.runNow(), HQ_SLACK_LEDGER_POLL_MS)
  flight.schedule()
  return {
    stop: () => {
      stopped = true
      stopInterval()
      flight.dispose()
    },
    delays: () => {
      const taken = { delays: state.delays, gaps: state.gaps ?? [], slowest: state.slowest ?? null }
      state = { ...state, delays: [], gaps: [], slowest: null }
      return taken
    }
  }
}
