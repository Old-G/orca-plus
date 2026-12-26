// Custom build (hq-ledger-sources): a ledger reader failing in silence leaves its conversations stale
// with no word anywhere, so a failure becomes one background row in the journal — the same failure at
// most once an hour. The readers of outside services report through hqReaderReports, which also waits out
// a network blip.
import type { HqJournalInput } from '../../shared/hq-journal'
import { HQ_JOURNAL_ALL_ROOMS } from '../../shared/hq-journal'
import { hqJobRow } from '../hq-journal/hq-journal-jobs'
import {
  hqReaderErrorMessage,
  hqRouterReaderFailure,
  hqRouterReaderLine,
  type HqRouterReaderSource
} from './hq-router-reader-log'
import { writeHqRouterLog } from './hq-router-log'
import { hqReaderHealth, type HqReaderHealth } from './hq-reader-outage'

const ERROR_REPEAT_MS = 60 * 60_000

/** `what` is the reader's loss in words («Slack DMs and threads not read»). */
export function hqLedgerErrorReporter(
  tag: string,
  what: string,
  record: (rows: HqJournalInput[]) => void,
  now: () => number = Date.now
): (error: unknown) => void {
  let last: { found: string; at: number } | null = null
  return (error) => {
    console.warn(`[${tag}] pass failed:`, error)
    const found = `${what}: ${hqReaderErrorMessage(error, Math.max(0, 198 - what.length))}`
    if (last?.found === found && now() - last.at < ERROR_REPEAT_MS) {
      return
    }
    last = { found, at: now() }
    record([ledgerRow(found, now())])
  }
}

function ledgerRow(found: string, at: number, job = 'ledger'): HqJournalInput {
  return hqJobRow({ job, found }, { room: HQ_JOURNAL_ALL_ROOMS, project: null, firm: false }, at)
}

/** How a reader of an outside service says it stopped reading, and that it reads again: one line each in
 *  the router log (`router`) and the journal (`record`). `what` is what it reads («ClickUp comments»). */
export function hqReaderReports(options: {
  tag: string
  what: string
  pollMs: number
  router?: HqRouterReaderSource
  /** The journal's job name. */
  job?: string
  record?: (rows: HqJournalInput[]) => void
  write?: (line: string) => void
  now?: () => number
}): HqReaderHealth {
  const { tag, what, router, record, write = writeHqRouterLog, now = Date.now } = options
  const log = (decision: string): void => {
    if (router) {
      write(hqRouterReaderLine(router, '-', decision, now()))
    }
  }
  const health = hqReaderHealth({
    pollMs: options.pollMs,
    now,
    report: (error) => {
      if (router) {
        log(hqRouterReaderFailure(router, what, error))
      }
      const found = `${what} not read: ${hqReaderErrorMessage(error, 189 - what.length)}`
      record?.([ledgerRow(found, now(), options.job)])
    },
    recovered: (afterMs) => {
      const again = `${what} read again after ${Math.max(1, Math.round(afterMs / 60_000))} min`
      log(`recovered: ${again}`)
      record?.([ledgerRow(again, now(), options.job)])
    }
  })
  return {
    failed: (error) => {
      console.warn(`[${tag}] pass failed:`, error)
      health.failed(error)
    },
    passed: health.passed
  }
}
