import { duplicateStatus, reviewIdentity } from './hq-incoming-duplicate'
import type { IncomingReviewResult } from '../../shared/hq-incoming-review'
import type { ReviewState } from '../orca-plus/pulse/pulse-incoming-reviews'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  incomingBody,
  directDispatch,
  emptyAdmissionRefusal,
  incomingDispatch,
  exactWithdrawal,
  verifiedQueueMessage
} from './hq-incoming-receipt'
import { incomingInput } from './hq-incoming-input'
import { earlierDelivery } from './hq-incoming-legacy'
import { submitNativeTurn } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { launchHqBackgroundChat, limitHqChatToAuto } from './hq-background-chat'
import { closeUnusedRouterChat } from './hq-router-unused-chat'
import { incomingHash } from './hq-incoming-hold'
import { nativeStamp, type IncomingHost, type IncomingRoute } from './hq-incoming-scope'
import { changed } from './hq-incoming-commands'
import type { PreparedIncoming } from './hq-incoming-memory'

const sender = 'hq-incoming-review'
function outcome(state: ReviewState): IncomingReviewResult {
  if (state === 'accepted') {
    return { kind: 'accepted', message: 'Выбранный чат агента принял сообщение.' }
  }
  if (state === 'skipped') {
    return { kind: 'skipped', message: 'Пропущено. Сообщение осталось локально.' }
  }
  if (state === 'rejected') {
    return {
      kind: 'rejected',
      message: 'Чат отклонил передачу. Другому чату ничего не отправлено.'
    }
  }
  if (state === 'queued') {
    return {
      kind: 'queued',
      message:
        'Сообщение в очереди выбранного чата. Проверьте статус здесь, без повторной отправки.'
    }
  }
  return {
    kind: 'unknown',
    message: 'Приём сообщения пока не подтверждён. Проверьте статус первой передачи.'
  }
}
export function incomingDelivery(host: IncomingHost) {
  const { runtime, store } = host
  const db = runtime.pulseIntake().reviews
  const oneStatus = async (itemId: string): Promise<IncomingReviewResult> => {
    const prior = db.status(itemId)
    if (!prior || prior.state === 'rejected') {
      const input = incomingInput(runtime, itemId)
      if (input?.waiting) {
        const earlier = await earlierDelivery(runtime, input, true)
        if (earlier) {
          return earlier
        }
      }
      if (!prior) {
        return changed
      }
    }
    if (!['unknown', 'queued', 'reserved'].includes(prior.state)) {
      return outcome(prior.state)
    }
    const native = getStructuredAgentSessionHost()
    if (!native || !prior.session) {
      return outcome(prior.state)
    }
    const proof = await native.deps.store
      .readCommandReceipt({ kind: 'global' }, prior.operation)
      .catch(() => null)
    if (proof?.verdict !== 'readable' || getStructuredAgentSessionHost() !== native) {
      return outcome(prior.state)
    }
    const { receipt } = proof
    if (
      receipt.method !== 'agentSession.send' ||
      receipt.operationId !== prior.operation ||
      incomingHash(receipt.sessionId) !== prior.session ||
      receipt.callerKey !== `trusted-local:${sender}:${receipt.sessionId}`
    ) {
      return outcome('unknown')
    }
    if (receipt.status === 'rejected') {
      // A prior queue/admission conflicts with this refusal. It may have retained its own Retry.
      if (prior.state !== 'unknown' || prior.message || !db.fingerprint(prior.operation)) {
        return outcome('unknown')
      }
      return outcome(db.settle(prior.operation, itemId, 'rejected', receipt.sessionId))
    }
    const message =
      receipt.result.kind === 'queued-draft'
        ? receipt.result.messageId
        : (prior.message ?? prior.operation)
    const result = await native
      .waitForSendSettlement(receipt.sessionId, message, { budgetMs: 1500 })
      .catch(() => null)
    if (!result?.value || native !== getStructuredAgentSessionHost()) {
      return outcome(prior.state)
    }
    if (prior.message && prior.message !== message) {
      return outcome('unknown')
    }
    if ('queued' in result.value && result.value.queued.state === 'withdrawn') {
      const queued = await verifiedQueueMessage(receipt.result, prior.operation, async () =>
        (await native.journalReads(receipt.sessionId)).submission(prior.operation)
      )
      if (
        native !== getStructuredAgentSessionHost() ||
        !exactWithdrawal(result.value, message, queued) ||
        (!prior.message && message !== prior.operation)
      ) {
        return outcome('unknown')
      }
      return outcome(db.settle(prior.operation, itemId, 'rejected', receipt.sessionId, message))
    }
    const fingerprint = db.fingerprint(prior.operation)
    if (!fingerprint) {
      return outcome('unknown')
    }
    const state = incomingDispatch(result.value, message, [fingerprint])
    if (
      state === 'unknown' &&
      'submission' in result.value &&
      result.value.submission.payloadFingerprint !== fingerprint
    ) {
      return {
        kind: 'unknown',
        message:
          'Текст в очереди изменён или недоступен. Приём согласованного текста не подтверждён. Повторная отправка заблокирована.'
      }
    }
    return outcome(db.settle(prior.operation, itemId, state, receipt.sessionId, message))
  }
  const status = (id: string) => duplicateStatus(host, id, oneStatus)
  return {
    status,
    previous: ({ input }: PreparedIncoming) => earlierDelivery(runtime, input, false),
    skip({ input, review, scope }: PreparedIncoming) {
      return db.claim(
        {
          item: input.item,
          keys: input.keys,
          identity: reviewIdentity(input, review?.original, scope?.key),
          operation: mintAgentSessionOperationId(Date.now()),
          provider: input.source,
          changes: 0
        },
        true
      )
    },
    async send(
      { input, review, scope }: PreparedIncoming,
      route: IncomingRoute,
      packet: string,
      changes: number,
      valid: () => boolean
    ): Promise<IncomingReviewResult> {
      const native = getStructuredAgentSessionHost()
      if (!native || !valid()) {
        return changed
      }
      const earlier = await earlierDelivery(runtime, input, true)
      if (earlier) {
        return earlier
      }
      if (!valid() || native !== getStructuredAgentSessionHost()) {
        return changed
      }
      const operation = mintAgentSessionOperationId(Date.now())
      const { item, keys, source } = input
      if (
        !db.claim({
          item,
          keys,
          operation,
          provider: source,
          identity: reviewIdentity(input, review?.original, scope?.key),
          changes,
          session: route.session ?? undefined
        })
      ) {
        return status(item.id)
      }
      let chat = route.session
      let started = false
      let admitting = false
      const guardFailure = new Error('Incoming review changed before admission.')
      const refusedBeforeWrite = async (emptyJournalRefusal = false) => {
        if ((admitting && !emptyJournalRefusal) || native !== getStructuredAgentSessionHost()) {
          return false
        }
        const proof = await native.deps.store
          .readCommandReceipt({ kind: 'global' }, operation)
          .catch(() => null)
        if (native !== getStructuredAgentSessionHost() || proof?.verdict !== 'absent') {
          return false
        }
        if (!admitting) {
          return true
        }
        if (!chat || !emptyJournalRefusal) {
          return false
        }
        const response = await native.reads.sendAnswer(chat, operation).catch(() => null)
        return response?.kind === 'absent' && native === getStructuredAgentSessionHost()
      }
      const unsent = (): IncomingReviewResult =>
        db.abandon(operation, item.id)
          ? {
              kind: 'rejected',
              message: 'Сообщение не передано. Проверьте карточку заново или пропустите её.'
            }
          : outcome('unknown')
      try {
        if (!chat) {
          if (!valid()) {
            return unsent()
          }
          const start = await launchHqBackgroundChat(
            runtime,
            { kind: 'existing', worktreeId: route.worktree },
            { role: 'worker' }
          )
          if (!start.ok) {
            return unsent()
          }
          chat = start.sessionId
          if (
            start.worktreeId !== route.worktree ||
            !db.bind(operation, chat) ||
            !valid() ||
            !(await limitHqChatToAuto(chat, sender)) ||
            !valid()
          ) {
            await closeUnusedRouterChat(runtime, store, start.worktreeId, chat, start.tabId).catch(
              () => undefined
            )
            return unsent()
          }
        }
        const destination = chat
        const stamp = nativeStamp(destination, route.worktree, !route.session)
        const check = () => {
          if (
            !stamp ||
            native !== getStructuredAgentSessionHost() ||
            !valid() ||
            nativeStamp(destination, route.worktree, !route.session) !== stamp ||
            db.status(item.id)?.operation !== operation
          ) {
            throw guardFailure
          }
        }
        check()
        const fingerprint = incomingBody(destination, packet)
        if (!db.begin(operation, item.id, destination, fingerprint)) {
          return unsent()
        }
        started = true
        const result = await submitNativeTurn(destination, packet, sender, operation, check, () => {
          admitting = true
        })
        const message =
          result?.kind === 'queued'
            ? result.queued.messageId
            : result?.kind === 'sent'
              ? result.clientMessageId
              : undefined
        let state = directDispatch(result, operation, fingerprint)
        if (!result || (result.kind === 'refused' && state === 'rejected')) {
          state = (await refusedBeforeWrite(emptyAdmissionRefusal(result))) ? 'rejected' : 'unknown'
        }
        const saved = db.settle(operation, item.id, state, destination, message)
        return outcome(saved)
      } catch (error) {
        if (!started) {
          return unsent()
        }
        if (error === guardFailure && chat && (await refusedBeforeWrite())) {
          return outcome(db.settle(operation, item.id, 'rejected', chat))
        }
        return outcome(db.settle(operation, item.id, 'unknown'))
      }
    }
  }
}
