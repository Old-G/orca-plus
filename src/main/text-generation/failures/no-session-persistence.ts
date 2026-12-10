// Custom build (aux-transcripts): Orca+'s own throwaway `claude -p` runs pass this so they leave no
// transcript. A Claude CLI too old for the flag refuses the whole run instead.
import type { InternalTextGenerationResult } from '../source-control-text-generation-types'

export const NO_SESSION_PERSISTENCE = '--no-session-persistence'
const REFUSAL = `unknown option '${NO_SESSION_PERSISTENCE}'`

/** True when the CLI refused the run because it has no --no-session-persistence. */
export function refusedNoSessionPersistence(result: InternalTextGenerationResult): boolean {
  return (
    !result.success &&
    [result.error, result.failureOutput?.stderr, result.failureOutput?.stdout].some((text) =>
      text?.includes(REFUSAL)
    )
  )
}

/** The same arguments without the flag, for the one retry on such a CLI. */
export function withoutNoSessionPersistence(args: string | undefined): string | undefined {
  if (args === undefined) {
    return undefined
  }
  return args
    .split(/\s+/)
    .filter((arg) => arg && arg !== NO_SESSION_PERSISTENCE)
    .join(' ')
}
