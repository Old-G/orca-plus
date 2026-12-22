import { redactString } from '../../../shared/observability/redactor'
import { stripAnsiControlSequences } from '../../../shared/source-control/ai/generation/commit-message-agent-output'

const URL_PARAMETERS = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#]*)[?#]\S*/gi
// The CLI's output is cut from the front, so link parameters and codes can arrive without their URL.
const OPAQUE_RUN = /[\w%&=+#~-]{32,}/g
// An account is named as `email (organization)`.
const ACCOUNT = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}(?: \([^\n]*?\)(?=[.,]))?/gi

/** A failed login's message carries Claude's own output, sign-in link included. */
export function describeClaudeSignInFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return redactString(
    stripAnsiControlSequences(message)
      .replace(URL_PARAMETERS, '$1?[redacted]')
      .replace(OPAQUE_RUN, '[redacted]')
      .replace(ACCOUNT, '[account]')
  )
}

export async function withClaudeSignInFailureLog<T>(
  step: 'sign-in' | 're-auth' | 'begin' | 'finish',
  operation: Promise<T>
): Promise<T> {
  try {
    return await operation
  } catch (error) {
    console.warn(`[claude-accounts] Claude ${step} failed:`, describeClaudeSignInFailure(error))
    throw error
  }
}
