// Custom build (router cards diag, owner 10.12): logs/hq-router.log gets one line per decision of the
// ClickUp / mail / GitLab card readers — a card raised, or skipped and why — and per reader failure, so
// «no cards» is answered by reading the log instead of a debugger. A reader rereads a window every few
// minutes; the same decision on the same source is written once.
import { writeHqRouterLog } from './hq-router-log'

export type HqRouterReaderSource = 'clickup' | 'mail' | 'gitlab'

const LOGGED_MAX = 2_000
const logged = new Set<string>()

/** `2026-12-10T18:00:00.000Z card clickup <link> skip: not for the owner`. */
export function hqRouterReaderLine(
  source: HqRouterReaderSource,
  subject: string,
  decision: string,
  now: number
): string {
  return `${new Date(now).toISOString()} card ${source} ${subject || '-'} ${decision}\n`
}

/** Writes the decision once per source, subject and decision. */
export function logHqRouterReader(
  source: HqRouterReaderSource,
  subject: string,
  decision: string,
  write: (line: string) => void = writeHqRouterLog,
  now: number = Date.now()
): void {
  const key = `${source}\n${subject}\n${decision}`
  if (logged.has(key)) {
    return
  }
  if (logged.size >= LOGGED_MAX) {
    logged.clear()
  }
  logged.add(key)
  write(hqRouterReaderLine(source, subject, decision, now))
}

/** What the owner does about a reader failure, when the error says. Google answers a dead refresh token
 *  with a bare «Bad Request» (invalid_grant). */
export function hqRouterReaderHint(source: HqRouterReaderSource, message: string): string | null {
  if (source === 'mail' && /bad request|invalid_grant|expired or revoked/i.test(message)) {
    return 'Gmail sign-in expired: reconnect Gmail in Settings'
  }
  return null
}

const ERROR_REPEAT_MS = 60 * 60_000

/** The reader's error reporter, plus a router-log line per failure — the same one at most once an hour. */
export function withHqRouterReaderError(
  source: HqRouterReaderSource,
  what: string,
  report: (error: unknown) => void,
  write: (line: string) => void = writeHqRouterLog,
  now: () => number = Date.now
): (error: unknown) => void {
  let last: { message: string; at: number } | null = null
  return (error) => {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 200)
    if (!(last?.message === message && now() - last.at < ERROR_REPEAT_MS)) {
      last = { message, at: now() }
      const hint = hqRouterReaderHint(source, message)
      const decision = `error: ${what}: ${message}${hint ? ` — ${hint}` : ''}`
      write(hqRouterReaderLine(source, '-', decision, now()))
    }
    report(error)
  }
}

export function resetHqRouterReaderLogForTests(): void {
  logged.clear()
}
