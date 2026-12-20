import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { nativeTurnDispatch } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import type { StructuredSessionTurnOutcome } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'

// Why (Codex 20.12 P1): a retry of a turn the chat has not accepted yet must replay the same operation id.
const pendingOperations = new Map<string, string>()
const PENDING_OPERATIONS_MAX = 64

/** The operation id for one legacy send, and the read of where the chat's admission of it stands. */
export function legacyTurn(sessionId: string, prompt: string) {
  const key = `${sessionId}\0${prompt}`
  const operationId = pendingOperations.get(key) ?? mintAgentSessionOperationId(Date.now())
  return {
    operationId,
    async settle(outcome: StructuredSessionTurnOutcome) {
      let state = nativeTurnDispatch(outcome)
      if (state === 'queued' && outcome.kind === 'queued') {
        const settled = await getStructuredAgentSessionHost()
          ?.waitForSendSettlement(sessionId, outcome.queued.messageId, { budgetMs: 1_500 })
          .catch(() => undefined)
        state = nativeTurnDispatch(outcome, settled?.value)
      }
      pendingOperations.delete(key)
      if (state !== 'accepted' && state !== 'rejected') {
        pendingOperations.set(key, operationId)
        if (pendingOperations.size > PENDING_OPERATIONS_MAX) {
          pendingOperations.delete(pendingOperations.keys().next().value!)
        }
      }
      return state
    }
  }
}

type PendingStart = { worktreeId?: string; sessionId: string; tabId?: string; prompt: string }
const pendingStarts = new Map<string, PendingStart>()

/** The new chat of a legacy start whose first turn is still pending, by the card it answers. */
export const pendingLegacyStart = {
  get: (key?: string) => (key ? pendingStarts.get(key) : undefined),
  set(key: string | undefined, start: PendingStart | null) {
    if (!key) {
      return
    }
    pendingStarts.delete(key)
    if (start) {
      pendingStarts.set(key, start)
      if (pendingStarts.size > PENDING_OPERATIONS_MAX) {
        pendingStarts.delete(pendingStarts.keys().next().value!)
      }
    }
  }
}
