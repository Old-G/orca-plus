import { reviewIdentity } from './hq-incoming-duplicate'
import type { IncomingReviewResult } from '../../shared/hq-incoming-review'
import {
  agentSessionSendBodyFingerprint,
  structuredAgentSessionMessageSendMutation
} from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readWaitingReplyReceipt,
  waitingReplyOperationId
} from '../orca-plus/waiting-replies/waiting-reply-admission'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { incomingHash } from './hq-incoming-hold'
import { incomingInput, type IncomingInput } from './hq-incoming-input'
import { exactWithdrawal, incomingDispatch, verifiedQueueMessage } from './hq-incoming-receipt'

const unconfirmed: IncomingReviewResult = {
  kind: 'unknown',
  message: 'Нельзя подтвердить прежнюю передачу. Повторная отправка заблокирована.'
}

// Recover only from a trusted receipt and the actual payload. Never invoke the old Pass or Slack marks.
export async function earlierDelivery(
  runtime: OrcaRuntimeService,
  input: IncomingInput,
  settle: boolean
): Promise<IncomingReviewResult | null> {
  const { waiting, item, keys, source } = input
  if (!waiting || input.stale || !waiting.replyTs || !waiting.agentSessionId) {
    return null
  }
  const db = runtime.pulseIntake().reviews
  const operation = waitingReplyOperationId(waiting)
  if (db.legacyWithdrawn(operation)) {
    return null
  }
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return unconfirmed
  }
  const proof = await host.deps.store
    .readCommandReceipt({ kind: 'global' }, operation)
    .catch(() => null)
  if (!proof) {
    return unconfirmed
  }
  const prior = await readWaitingReplyReceipt(waiting, async () => proof)
  if (host !== getStructuredAgentSessionHost()) {
    return unconfirmed
  }
  if (prior === false) {
    return db.legacy(operation) ? unconfirmed : null
  }
  if (!prior || proof.verdict !== 'readable' || proof.receipt.status !== 'accepted') {
    return unconfirmed
  }
  const { sessionId } = prior
  if (db.legacy(operation, sessionId) !== incomingHash(sessionId)) {
    return unconfirmed
  }
  if (!settle) {
    return {
      kind: 'unknown',
      message: 'Обнаружена прежняя передача. Проверьте её статус без повторной отправки.'
    }
  }
  const result = await host
    .waitForSendSettlement(sessionId, operation, { budgetMs: 1500 })
    .catch(() => null)
  if (!result?.value || host !== getStructuredAgentSessionHost()) {
    return unconfirmed
  }
  const receipt = proof.receipt
  const value = result.value
  if ('queued' in value) {
    const queued = await verifiedQueueMessage(receipt.result, operation, async () =>
      (await host.journalReads(sessionId)).submission(operation)
    )
    if (
      host !== getStructuredAgentSessionHost() ||
      queued !== operation ||
      value.clientMessageId !== operation ||
      value.queued.messageId !== operation
    ) {
      return unconfirmed
    }
    if (exactWithdrawal(value, operation, queued)) {
      if (incomingInput(runtime, item.id)?.basis !== input.basis) {
        return unconfirmed
      }
      const released = db.claim({
        item,
        keys,
        operation,
        session: sessionId,
        provider: source,
        changes: 0,
        previous: 'withdrawn'
      })
      return released
        ? {
            kind: 'rejected',
            message: 'Прежний черновик отозван. Проверьте карточку заново или пропустите её.'
          }
        : unconfirmed
    }
    return {
      kind: 'queued',
      message: 'Прежнее сообщение всё ещё в очереди. Проверяйте исходную передачу.'
    }
  }
  if (value.submission.dispatchState !== 'accepted' || !receipt.fingerprint) {
    return unconfirmed
  }
  // The original queue-if-active request, including its checkpoint, is bound by the command receipt.
  const body = await Promise.resolve()
    .then(() => host.journalReads(sessionId))
    .then((reads) => reads.submissionBody(operation, { family: true }))
    .catch(() => null)
  if (
    !body ||
    body.kind !== 'message' ||
    body.role !== 'user' ||
    host !== getStructuredAgentSessionHost()
  ) {
    return unconfirmed
  }
  const envelope = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: operation,
    expectedRuntimeFence: null,
    body,
    delivery: 'queue-if-active'
  }).envelope
  if (envelope.payloadFingerprint !== receipt.fingerprint) {
    return unconfirmed
  }
  const state = incomingDispatch(value, operation, [
    agentSessionSendBodyFingerprint(sessionId, body)
  ])
  if (state !== 'accepted' || incomingInput(runtime, item.id)?.basis !== input.basis) {
    return unconfirmed
  }
  if (
    !db.claim({
      item,
      keys,
      operation,
      session: sessionId,
      provider: source,
      changes: 0,
      identity: reviewIdentity(input),
      previous: true
    })
  ) {
    return unconfirmed
  }
  return { kind: 'accepted', message: 'Чат уже получил прежний ответ. Повторной отправки не было.' }
}
