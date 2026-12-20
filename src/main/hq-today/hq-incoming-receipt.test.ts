import { expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../../shared/agent-session/journal/agent-session-journal-types'
import { incomingBody, directDispatch, incomingDispatch } from './hq-incoming-receipt'

const operation = 'send-1'
const fingerprint = incomingBody('chat', 'first\nsecond')
function state(patch: Partial<AgentJournalSubmission>) {
  const submission: AgentJournalSubmission = {
    clientMessageId: operation,
    fence: 1,
    payloadFingerprint: fingerprint,
    dispatchState: 'accepted',
    providerItemId: 'receipt',
    submittedAt: 10,
    resolvedAt: 11,
    reason: null,
    ...patch
  }
  return incomingDispatch({ clientMessageId: operation, submission }, operation, [fingerprint])
}
it('verifies the body and queue identity independently of the provider acknowledgement', () => {
  expect(state({})).toBe('accepted')
  expect(state({ clientMessageId: 'later', queuedMessageId: operation })).toBe('accepted')
  expect(state({ clientMessageId: 'another' })).toBe('unknown')
  expect(state({ queuedMessageId: 'another' })).toBe('unknown')
  expect(state({ payloadFingerprint: '' })).toBe('unknown')
  expect(state({ payloadFingerprint: incomingBody('chat', 'first\r\nsecond') })).toBe('unknown')
  expect(state({ payloadFingerprint: incomingBody('other', 'first\nsecond') })).toBe('unknown')
})
it('releases only terminal rejection without a surviving draft', () => {
  expect(state({ dispatchState: 'rejected' })).toBe('rejected')
  expect(state({ dispatchState: 'rejected', keptAsQueuedMessageId: 'retry' })).toBe('queued')
  expect(state({ dispatchState: 'rejected', queuedMessageId: operation })).toBe('queued')
  expect(state({ dispatchState: 'rejected', payloadFingerprint: 'unexpected' })).toBe('unknown')
  for (const code of [
    'agent_session_operation_conflict',
    'agent_session_operation_unknown',
    'agent_session_journal_unreadable'
  ] as const) {
    expect(
      directDispatch(
        { kind: 'refused', refusal: { code, message: 'unavailable' } },
        operation,
        fingerprint
      )
    ).toBe('unknown')
  }
  expect(directDispatch(null, operation, fingerprint)).toBe('unknown')
})
it('separates non-admission facts from lost ownership or an in-flight command', () => {
  for (const reason of [
    'sessionNotAttached',
    'noLiveOwner',
    'recordMissing',
    'replaySuperseded',
    'leaseMoved',
    'ownerUnproven'
  ] as const) {
    const result = directDispatch(
      {
        kind: 'refused',
        refusal: {
          code: 'agent_session_ownership_unknown',
          details: { reason },
          message: 'untrusted status'
        }
      },
      operation,
      fingerprint
    )
    expect(result).toBe(
      ['sessionNotAttached', 'noLiveOwner', 'recordMissing'].includes(reason)
        ? 'rejected'
        : 'unknown'
    )
  }
  expect(
    directDispatch(
      {
        kind: 'refused',
        refusal: { code: 'agent_session_ownership_unknown', message: 'sessionNotAttached' }
      },
      operation,
      fingerprint
    )
  ).toBe('unknown')
})
