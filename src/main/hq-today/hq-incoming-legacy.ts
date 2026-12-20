import type { IncomingReviewResult } from '../../shared/hq-incoming-review'
import { hqReplyGitLabDone, hqReplyGitLabFact } from '../../shared/hq-reply-gitlab'
import { hqWaitingReplyPrompt } from '../../shared/hq-waiting-replies'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readWaitingReplyReceipt,
  waitingReplyOperationId
} from '../orca-plus/waiting-replies/waiting-reply-admission'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { incomingHash } from './hq-incoming-hold'
import { incomingInput, type IncomingInput } from './hq-incoming-input'
import { incomingBody, incomingDispatch } from './hq-incoming-receipt'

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
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return unconfirmed
  }
  const prior = await readWaitingReplyReceipt(waiting, (id) =>
    host.deps.store.readCommandReceipt({ kind: 'global' }, id)
  )
  if (host !== getStructuredAgentSessionHost()) {
    return unconfirmed
  }
  if (prior === false) {
    return db.legacy(operation) ? unconfirmed : null
  }
  if (!prior) {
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
  const byRule = hqReplyGitLabDone(waiting)
    ? { ...waiting, reply: hqReplyGitLabFact(waiting.reply) }
    : waiting
  const prompts = [
    hqWaitingReplyPrompt(waiting),
    hqWaitingReplyPrompt(waiting, { forwarded: true }),
    hqWaitingReplyPrompt(byRule, { byRule: true })
  ]
  const fingerprints = prompts
    .flatMap((text) => [text, [input.address?.memory, text].filter(Boolean).join('\n')])
    .map((text) => incomingBody(sessionId, text))
  const state = incomingDispatch(result.value, operation, fingerprints)
  if (state === 'queued') {
    return {
      kind: 'queued',
      message: 'Прежнее сообщение всё ещё в очереди. Проверяйте исходную передачу.'
    }
  }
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
      previous: true
    })
  ) {
    return unconfirmed
  }
  return { kind: 'accepted', message: 'Чат уже получил прежний ответ. Повторной отправки не было.' }
}
