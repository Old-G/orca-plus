// Custom build (router cards diag, owner 10.12): logs/hq-router.log gets one line per decision of the
// ClickUp / mail / GitLab card readers — a card raised, or skipped and why — and per reader failure, so
// «no cards» is answered by reading the log instead of a debugger. A reader rereads a window every few
// minutes; the same decision on the same source is written once.
import { createHmac, randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getLogsDirectory } from '../observability/logs-directory'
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
  ref: string,
  decision: string,
  write: (line: string) => void = writeHqRouterLog,
  now: number = Date.now()
): void {
  const subject = source === 'mail' && ref ? hqRouterMailDiagId(ref) : ref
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

// Why (Codex P1 mailbox-data-retained, T13): a Gmail link carries the mailbox address (`authuser`) and the
// message id. The log names a letter by an opaque id instead: a keyed hash under a key that lives only in
// memory and changes on every disconnect, so no line can be matched back to a message or a mailbox.
let mailKey = randomBytes(32)

/** `mail#<12 hex>` for a letter's link or key; the same letter gives the same id until a disconnect. */
export function hqRouterMailDiagId(ref: string): string {
  return `mail#${createHmac('sha256', mailKey).update(ref).digest('hex').slice(0, 12)}`
}

/** The mail reader's line carries no mailbox data: `mail#…` for a letter, `-` for a reader failure. */
function mailLineSubject(line: string): string | null {
  const match = / card mail (\S+) /.exec(line)
  return match ? match[1] : null
}

const MAILBOX_DATA = /mail\.google\.com|authuser=|\bgmail:/i

/** The log without the mailbox's lines: with `all`, every letter's line (a disconnect); without it,
 *  only lines that still carry a Gmail link, address or id (lines written before T13). */
export function hqRouterLogWithoutMail(text: string, all: boolean): string {
  return text
    .split(/(?<=\n)/)
    .filter((line) => {
      if (MAILBOX_DATA.test(line)) {
        return false
      }
      const subject = mailLineSubject(line)
      if (subject === null || subject === '-') {
        return true
      }
      return !all && subject.startsWith('mail#')
    })
    .join('')
}

/** Rewrites logs/hq-router.log without the mailbox's lines (see hqRouterLogWithoutMail). */
export async function forgetHqRouterLogMail(
  all: boolean,
  path: string = join(getLogsDirectory(), 'hq-router.log')
): Promise<void> {
  let text: string
  try {
    text = await readFile(path, 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return
    }
    throw error
  }
  const kept = hqRouterLogWithoutMail(text, all)
  if (kept !== text) {
    await writeFile(path, kept)
  }
}

/** On a disconnect: the letters' ids so far match nothing new, the once-only memory of them goes, and
 *  their lines leave the log. */
export function forgetHqRouterMailbox(path?: string): Promise<void> {
  mailKey = randomBytes(32)
  for (const key of logged) {
    if (key.startsWith('mail\n')) {
      logged.delete(key)
    }
  }
  return forgetHqRouterLogMail(true, path)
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

/** One line of a reader's error: glab boxes its error over several padded lines and a long URL whose
 *  query (the owner's username) pushed the reason past the cut (T18). */
export function hqReaderErrorMessage(error: unknown, max = 200): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(
      /"(https?:\/\/[^"]*)"/g,
      (_, url: string) => `"${url.replace(/\s+/g, '').replace(/\?.*$/, '')}"`
    )
    .replace(/(https?:\/\/[^\s"?]*)\?\S*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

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
    const message = hqReaderErrorMessage(error)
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
