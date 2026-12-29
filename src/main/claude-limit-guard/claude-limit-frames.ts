// Custom build (claude-limit-guard): what a native chat's stream-json frame says about its main agent.
import type { ClaudeLimitStopReason } from '../../shared/claude-limit-guard'
import {
  claudeHasReplayContent,
  readClaudeMessageEnvelope
} from '../claude/structured/journal/claude-structured-item-translation'
import {
  claudeAssistantText,
  claudeResultErrorText,
  claudeSignInVerdict
} from '../claude/structured/journal/claude-auth-error-classification'

export type ClaudeLimitNativeFrame = Record<string, unknown>

function isMainAgentFrame(frame: ClaudeLimitNativeFrame): boolean {
  return frame.parent_tool_use_id === null || frame.parent_tool_use_id === undefined
}

/** A stream-json frame that ends the main agent's turn on a usage limit. */
export function isClaudeLimitStopFrame(frame: ClaudeLimitNativeFrame): boolean {
  if (!isMainAgentFrame(frame)) {
    return false
  }
  if (frame.type === 'assistant') {
    return frame.error === 'rate_limit'
  }
  return frame.type === 'result' && frame.is_error === true && frame.api_error_status === 429
}

/** A frame that ends the main agent's turn on a rejected sign-in ("Please run /login · 403"). */
export function isClaudeAuthStopFrame(frame: ClaudeLimitNativeFrame): boolean {
  if (!isMainAgentFrame(frame)) {
    return false
  }
  if (frame.type === 'assistant') {
    return frame.error === 'authentication_failed'
  }
  return (
    frame.type === 'result' &&
    frame.is_error === true &&
    (frame.api_error_status === 401 || frame.api_error_status === 403)
  )
}

export function nativeStopReason(frame: ClaudeLimitNativeFrame): ClaudeLimitStopReason | null {
  return isClaudeLimitStopFrame(frame) ? 'limit' : isClaudeAuthStopFrame(frame) ? 'auth' : null
}

/** What a frame says of the sign-in it ran on; null when nothing. A refusal may leave the reason to
 *  the turn's `result` (`awaited`), which always settles it. */
export function nativeSignInVerdict(
  frame: ClaudeLimitNativeFrame,
  awaited: boolean
): ReturnType<typeof claudeSignInVerdict> | null {
  const isResult = frame.type === 'result' && isMainAgentFrame(frame)
  if (!isClaudeAuthStopFrame(frame) && !(awaited && isResult)) {
    return null
  }
  const text = isResult ? claudeResultErrorText(frame) : claudeAssistantText(frame)
  const verdict = claudeSignInVerdict(frame, text)
  return isResult && verdict === 'unsettled' ? 'ended' : verdict
}

/** A frame that proves the main agent is working again. */
export function isClaudeProgressFrame(frame: ClaudeLimitNativeFrame): boolean {
  return (
    isMainAgentFrame(frame) &&
    frame.type === 'assistant' &&
    frame.error === undefined &&
    frame.isApiErrorMessage !== true
  )
}

/** Claude's echo of a message the chat was sent, by anyone; a tool result is not one. */
export function isClaudeSentMessageFrame(frame: ClaudeLimitNativeFrame): boolean {
  if (frame.type !== 'user' || !isMainAgentFrame(frame)) {
    return false
  }
  const envelope = readClaudeMessageEnvelope(frame)
  return envelope !== null && claudeHasReplayContent(envelope)
}
