// Custom build (T18 router): glab is a Go binary, so a network blip reads «dial tcp: lookup gitlab.com:
// i/o timeout», «broken pipe», «connection reset by peer» — words the shared gh retry policy (ECONNRESET,
// HTTP 5xx) does not know. Every such blip failed a whole GitLab reader pass and logged an error; the
// pass-level calls now wait it out, and a pass that still fails is reported only when the next ones fail too.
import { extractExecError } from '../git/command-runner/process-capture/exec-error'

const TRANSIENT =
  /i\/o timeout|no such host|broken pipe|connection reset|connection refused|network is unreachable|tls handshake timeout|context deadline exceeded|\beof\b|client\.timeout exceeded|server misbehaving|no route to host|operation timed out|temporary failure in name resolution|rate limited|http 429|http 50[0234]|\b50[0234] (?:internal|bad gateway|service unavailable|gateway timeout)/i

function errorText(error: unknown): string {
  const { stderr } = extractExecError(error)
  const message = error instanceof Error ? error.message : ''
  return `${stderr}\n${message}`
}

/** A glab failure the network or GitLab's rate limit caused, not the request itself (403, 404, bad JSON). */
export function hqGlabTransient(error: unknown): boolean {
  return TRANSIENT.test(errorText(error))
}

const RETRY_AFTER = /retry after (\d+)\s*s/i
const RETRY_AFTER_MAX_MS = 60_000

/** Runs a read-only glab call again after a transient failure; the last failure is thrown as is. */
export async function hqGlabRetry<T>(
  run: () => Promise<T>,
  delaysMs: readonly number[] = [2_000, 8_000],
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (attempt >= delaysMs.length || !hqGlabTransient(error)) {
        throw error
      }
      const hinted = RETRY_AFTER.exec(errorText(error))
      await sleep(
        hinted ? Math.min(Number(hinted[1]) * 1_000, RETRY_AFTER_MAX_MS) : delaysMs[attempt]
      )
    }
  }
}

/** Why three: two minutes apart, a pass still failing after ~6 minutes is an outage worth a line. */
export const HQ_GLAB_MISSES_TO_REPORT = 3

/** Counts a reader's failed passes in a row: true when this failure should be reported. */
export function hqGlabMissCounter(): { failed: (error: unknown) => boolean; passed: () => void } {
  let misses = 0
  return {
    failed: (error) => {
      if (!hqGlabTransient(error)) {
        misses = 0
        return true
      }
      misses++
      return misses >= HQ_GLAB_MISSES_TO_REPORT
    },
    passed: () => {
      misses = 0
    }
  }
}
