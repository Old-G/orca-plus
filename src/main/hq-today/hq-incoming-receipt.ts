import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentSessionSendResult } from '../../shared/agent-session/agent-session-wire'
import type { StructuredSessionTurnOutcome } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import type { ReviewState } from '../orca-plus/pulse/pulse-incoming-reviews'

export type IncomingDispatch = Extract<ReviewState, 'accepted' | 'queued' | 'unknown' | 'rejected'>
export function incomingBody(sessionId: string, packet: string) {
  return agentSessionSendBodyFingerprint(sessionId, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: packet }]
  })
}

// A queued draft can be edited and later adopted under a different client message ID.
export function incomingDispatch(
  value: AgentSessionSendResult | undefined,
  message: string,
  fingerprints: readonly string[]
): IncomingDispatch {
  if (!value || value.clientMessageId !== message) {
    return 'unknown'
  }
  if ('queued' in value) {
    if (value.queued.messageId !== message) {
      return 'unknown'
    }
    return value.queued.state === 'withdrawn' ? 'rejected' : 'queued'
  }
  const row = value.submission
  if (
    (row.queuedMessageId ?? row.clientMessageId) !== message ||
    !row.payloadFingerprint ||
    !fingerprints.includes(row.payloadFingerprint)
  ) {
    return 'unknown'
  }
  if (row.dispatchState === 'accepted') {
    return 'accepted'
  }
  if (row.dispatchState !== 'rejected') {
    return 'unknown'
  }
  // A held rejection can still be retried independently in the native queue.
  return row.keptAsQueuedMessageId || row.queuedMessageId ? 'queued' : 'rejected'
}

export function exactWithdrawal(
  value: AgentSessionSendResult,
  message: string,
  queued: string | undefined
) {
  return (
    !!message &&
    queued === message &&
    value.clientMessageId === message &&
    'queued' in value &&
    value.queued.messageId === message &&
    value.queued.state === 'withdrawn'
  )
}

export function directDispatch(
  result: StructuredSessionTurnOutcome | null,
  operation: string,
  fingerprint: string
): IncomingDispatch {
  if (!result) {
    return 'unknown'
  }
  if (result.kind === 'refused') {
    const { code, details } = result.refusal
    switch (code) {
      case 'agent_session_ownership_unknown':
        return details?.reason === 'sessionNotAttached' ||
          details?.reason === 'noLiveOwner' ||
          details?.reason === 'recordMissing'
          ? 'rejected'
          : 'unknown'
      case 'agent_session_conflict':
        return details?.reason === 'chatStarting' ? 'rejected' : 'unknown'
      case 'execution_owner_reconciling':
        return details?.reason === 'hostReconciling' ? 'rejected' : 'unknown'
      case 'structured_agent_session_unsupported':
      case 'agent_session_checkpoint_stale':
      case 'agent_session_identity_required':
      case 'agent_session_operation_invalid':
      case 'agent_session_operation_capacity':
      case 'agent_session_item_revision_stale':
        return 'rejected'
      default:
        return 'unknown'
    }
  }
  const clientMessageId = result.clientMessageId
  if (clientMessageId !== operation) {
    return 'unknown'
  }
  return incomingDispatch(
    result.kind === 'queued'
      ? { clientMessageId, queued: result.queued }
      : result.submission
        ? { clientMessageId, submission: result.submission }
        : undefined,
    operation,
    [fingerprint]
  )
}
