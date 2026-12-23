import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  type HqJournalEntry
} from '../../shared/hq-journal'
import { createHqParentReports, type RelayDeps } from './hq-parent-reports'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hqTurnAnswer } from './hq-thread-pulse'
import { guardedNativeDelivery } from './hq-guarded-native-delivery'

const SETTLE_MS = 4_000
const RETRY_MS = 30_000

export function registerHqParentReports(
  deps: Omit<RelayDeps, 'deliver' | 'busy' | 'now' | 'answer'>
) {
  const relay = createHqParentReports({
    ...deps,
    now: Date.now,
    answer: hqTurnAnswer,
    busy: (child) => {
      const status = getStructuredAgentSessionHost()?.readStatusSummary(child)?.status
      return status === 'working'
    },
    ...guardedNativeDelivery('hq-worker-report')
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let retrying = false
  function schedule(retry = false) {
    if (timer && (!retrying || retry)) {
      return
    }
    if (timer) {
      clearTimeout(timer)
    }
    retrying = retry
    timer = setTimeout(
      () => {
        timer = undefined
        void relay
          .flush()
          .then(() => {
            if (relay.pending()) {
              schedule(true)
            }
          })
          .catch(() => {
            console.warn('[hq-worker-report] delivery failed, will retry')
            schedule(true)
          })
      },
      retry ? RETRY_MS : SETTLE_MS
    )
    timer.unref?.()
  }
  const started = Date.now()
  let since = started
  function observe(entry: HqJournalEntry) {
    try {
      if (relay.observe(entry)) {
        schedule()
      }
    } catch {
      console.warn('[hq-worker-report] could not queue the journal report')
    }
  }
  // Only a new terminal report can create a delivery. Restart resumes durable jobs, never old conversations.
  function synced() {
    if (!deps.enabled()) {
      return
    }
    const now = Date.now()
    try {
      let afterEntry: string | undefined
      do {
        const rows = deps.pulse.list({
          kind: HQ_JOURNAL_KIND.chatReport,
          since,
          oldestFirst: true,
          afterEntry,
          limit: 250
        })
        for (const entry of rows) {
          if (entry.source === 'chat-finished' || entry.source === HQ_JOURNAL_REPORT_SOURCE) {
            observe(entry)
          }
        }
        afterEntry = rows.length === 250 ? rows.at(-1)?.id : undefined
      } while (afterEntry)
      since = Math.max(started, now - 60_000)
      if (!timer && relay.pending()) {
        schedule()
      }
    } catch {
      console.warn('[hq-worker-report] could not read new reports')
    }
  }
  return { observe, synced }
}
