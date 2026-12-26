// Custom build (hq-ledger-sources): when the letters reader (hq-mail-ledger-reader) runs.
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'
import { createDebouncedSingleFlight } from '../orca-plus/debounced-single-flight'
import {
  runHqMailLedgerReader,
  type HqMailLedgerDeps,
  type HqMailLedgerState
} from './hq-mail-ledger-reader'
import { hqReaderInterval } from './hq-reader-interval'
import {
  hqNetworkFailure,
  hqReaderPass,
  hqReadRetry,
  type HqReaderHealth
} from './hq-reader-outage'

export const HQ_MAIL_LEDGER_POLL_MS = 2 * 60_000
const FIRST_POLL_MS = 50_000

export function startHqMailLedgerReader(
  deps: HqMailLedgerDeps,
  health: HqReaderHealth
): { stop: () => void; reset: () => void } {
  let state: HqMailLedgerState = { cursor: 0, seen: [] }
  // Custom build (google-disconnect-forget): a pass begun before a reset does not bring back the
  // old mailbox's cursor and ids.
  let generation = 0
  let stopped = false
  const flight = createDebouncedSingleFlight(
    async () => {
      if (deps.enabled() && claudeBackgroundAllows('mail ledger')) {
        const started = generation
        const live = (): boolean => started === generation && !stopped
        const retry = hqReadRetry(live)
        await hqReaderPass(
          health,
          async () => {
            let unread: unknown[] = []
            const next = await runHqMailLedgerReader(
              {
                ...deps,
                listRefs: retry(deps.listRefs),
                getLetter: retry(deps.getLetter),
                onPartial: (errors) => {
                  unread = errors
                }
              },
              state,
              live
            )
            if (started === generation) {
              state = next
            }
            if (unread.length > 0) {
              throw new Error(`Gmail could not read ${unread.length} messages. Retrying.`, {
                // Why: one refused letter among network failures is still a refusal.
                cause: unread.find((error) => !hqNetworkFailure(error)) ?? unread[0]
              })
            }
          },
          () => !live()
        )
      }
    },
    health.failed,
    FIRST_POLL_MS
  )
  const stopInterval = hqReaderInterval(() => {
    deps.onPoll?.()
    void flight.runNow()
  }, HQ_MAIL_LEDGER_POLL_MS)
  flight.schedule()
  return {
    stop: () => {
      stopped = true
      stopInterval()
      flight.dispose()
    },
    reset: () => {
      generation += 1
      state = { cursor: 0, seen: [] }
    }
  }
}
