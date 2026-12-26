// Custom build (N1, from T18): one rule for every background reader of mail, ClickUp, GitLab and Slack. A
// network blip is waited out inside the pass; a pass that still fails is an error only once the passes
// after it fail too, and the end of an outage that was reported is said once. Anything the network did not
// cause (a dead sign-in, 403, a broken answer) is reported at once.
import { extractExecError } from '../git/command-runner/process-capture/exec-error'
import { SLACK_TOKEN_DROPPED, SlackApiError } from '../slack/slack-request'
import { hqReaderErrorMessage } from './hq-router-reader-log'
import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'

const NETWORK_WORDS = new RegExp(
  [
    // glab (Go)
    'i/o timeout|no such host|broken pipe|connection reset|connection refused|network is unreachable',
    'tls handshake timeout|context deadline exceeded|\\beof\\b|client\\.timeout exceeded|server misbehaving',
    'no route to host|operation timed out|temporary failure in name resolution|glab timed out',
    // Node's fetch
    'fetch failed|aborted due to timeout|\\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\\b',
    '\\b(?:ENETUNREACH|ENETDOWN|EHOSTUNREACH|EPIPE)\\b|\\bUND_ERR_(?:SOCKET|\\w+_TIMEOUT)\\b',
    // Chromium's fetch
    'net::ERR_(?:NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|NETWORK_\\w+|INTERNET_DISCONNECTED|TIMED_OUT)',
    'net::ERR_(?:CONNECTION_\\w+|ADDRESS_UNREACHABLE|SOCKET_NOT_CONNECTED|EMPTY_RESPONSE)',
    'net::ERR_(?:HTTP2_PING_FAILED|QUIC_PROTOCOL_ERROR|PROXY_CONNECTION_FAILED)',
    // Rate limits
    'rate limited|rate limit reached|\\bratelimited\\b'
  ].join('|'),
  'i'
)
const HTTP_STATUS = /\bhttp[ _](\d{3})\b/i

/** The words of an error on one line. Why: glab boxes its error and wraps it between any two words, and the
 *  request it quotes (a group, a branch) may hold a reason's words or a status. */
function textOf(error: unknown): string {
  const { stderr } = extractExecError(error)
  const message = error instanceof Error ? error.message : ''
  const code = error instanceof Error ? Reflect.get(error, 'code') : null
  return stripAnsiEscapeSequences(`${stderr}\n${message}\n${typeof code === 'string' ? code : ''}`)
    .replace(/^Command failed: .*$/gm, '')
    .replace(/"https?:\/\/[^"]*"|https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
}

function statusOf(error: unknown, text: string): number | null {
  const status = error instanceof Error ? Reflect.get(error, 'status') : null
  return typeof status === 'number' ? status : Number(HTTP_STATUS.exec(text)?.[1]) || null
}

/** A failure the network, an overloaded server or a rate limit caused, not the request itself. */
export function hqNetworkFailure(error: unknown): boolean {
  let current = error
  for (let depth = 0; current && depth < 5; depth++) {
    const text = textOf(current)
    // Why the status alone decides: a refusal's body may hold any words.
    const status = statusOf(current, text)
    if (status !== null) {
      return status === 429 || (status >= 500 && status <= 504 && status !== 501)
    }
    if (NETWORK_WORDS.test(text)) {
      return true
    }
    current = current instanceof Error ? current.cause : null
  }
  return false
}

const RETRY_AFTER = /retry after (\d+)\s*s/i
const RETRY_AFTER_MAX_MS = 60_000
const RETRY_DELAYS_MS = [2_000, 8_000]

/** Wraps one read so it runs again after a network failure. Never for a send or a write. */
export type HqReadRetry = <Args extends unknown[], T>(
  read: (...args: Args) => Promise<T>
) => (...args: Args) => Promise<T>

/** The retries of one pass. Once a read has used them up, the rest of the pass does not wait: with the
 *  network down, thirty letters would each hold it for ten seconds. */
export function hqReadRetry(
  /** False once the connection changed or the reader stopped: the read is dropped, not repeated. */
  live: () => boolean = () => true,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
): HqReadRetry {
  let down = false
  return (read) =>
    async (...args) => {
      for (let attempt = 0; ; attempt++) {
        try {
          const value = await read(...args)
          down = false
          return value
        } catch (error) {
          if (!live() || !hqNetworkFailure(error)) {
            throw error
          }
          if (down || attempt >= RETRY_DELAYS_MS.length) {
            down = true
            throw error
          }
          const hinted = RETRY_AFTER.exec(textOf(error))
          await sleep(
            hinted
              ? Math.min(Number(hinted[1]) * 1_000, RETRY_AFTER_MAX_MS)
              : RETRY_DELAYS_MS[attempt]
          )
          if (!live()) {
            throw error
          }
        }
      }
    }
}

export type HqReaderHealth = { failed: (error: unknown) => void; passed: () => void }

/** Why: the third pass of a two-minute reader, the second of a five-minute one. */
const HELD_MS = 3.5 * 60_000
/** Why: the Mac wakes for seconds at night, before its network is up; failures further apart than a poll
 *  and the longest pass are separate blips, not one outage. */
const LONGEST_PASS_MS = 3 * 60_000
const REFUSAL_REPEAT_MS = 60 * 60_000

/** Decides which failed passes become an error line, and when to say the reader reads again. */
export function hqReaderHealth(options: {
  pollMs: number
  report: (error: unknown) => void
  /** After a reported error, once: how long the reader was failing. */
  recovered: (afterMs: number) => void
  now?: () => number
}): HqReaderHealth {
  const now = options.now ?? Date.now
  let misses = 0
  let since = 0
  let last = 0
  let held = false
  let reportedSince: number | null = null
  let refusal: { message: string; at: number } | null = null
  const report = (error: unknown, from: number): void => {
    reportedSince ??= from
    options.report(error)
  }
  return {
    failed: (error) => {
      // Why: the owner disconnected Slack while the pass ran; that is no failure.
      if (error instanceof SlackApiError && error.code === SLACK_TOKEN_DROPPED) {
        return
      }
      const at = now()
      if (!hqNetworkFailure(error)) {
        const message = hqReaderErrorMessage(error)
        if (refusal?.message !== message || at - refusal.at >= REFUSAL_REPEAT_MS) {
          refusal = { message, at }
          report(error, at)
        }
        return
      }
      if (misses === 0 || at - last > options.pollMs + LONGEST_PASS_MS) {
        misses = 0
        since = at
      }
      misses++
      last = at
      if (!held && misses > 1 && at - since >= HELD_MS) {
        held = true
        report(error, since)
      }
    },
    passed: () => {
      misses = 0
      held = false
      if (reportedSince !== null) {
        options.recovered(now() - reportedSince)
        reportedSince = null
      }
    }
  }
}

/** Runs one pass and tells `health` how it went; a pass cut off by a changed connection says nothing. */
export async function hqReaderPass(
  health: HqReaderHealth,
  run: () => Promise<void>,
  cancelled: () => boolean = () => false
): Promise<void> {
  try {
    await run()
  } catch (error) {
    if (!cancelled()) {
      health.failed(error)
    }
    return
  }
  if (!cancelled()) {
    health.passed()
  }
}
