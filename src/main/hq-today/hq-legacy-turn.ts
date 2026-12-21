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

/** True while the chat has a live session that can take a turn. */
export function legacyChatOpen(sessionId: string) {
  const host = getStructuredAgentSessionHost()
  return !host || !!host.deps.store.getRecord(sessionId)?.lease.runtimeFence
}

/** Where a closed chat's pending legacy turn stands: the global receipt is the only proof of admission. */
export async function closedLegacyTurn(sessionId: string, prompt: string) {
  const host = getStructuredAgentSessionHost()
  const key = `${sessionId}\0${prompt}`
  const operationId = pendingOperations.get(key)
  if (!host || legacyChatOpen(sessionId) || !operationId) {
    return 'unknown' as const
  }
  const proof = await host.deps.store
    .readCommandReceipt({ kind: 'global' }, operationId)
    .catch(() => null)
  // Why: a second click reading the same receipt must not free the card twice.
  if (
    host !== getStructuredAgentSessionHost() ||
    pendingOperations.get(key) !== operationId ||
    !proof ||
    proof.verdict === 'unreadable'
  ) {
    return 'unknown' as const
  }
  if (proof.verdict === 'readable' && proof.receipt.status === 'accepted') {
    if (proof.receipt.sessionId !== sessionId) {
      return 'unknown' as const
    }
    // Why: a draft still queued in a closed chat never reaches its agent; only a journal row was taken.
    if (proof.receipt.result.kind !== 'queued-draft') {
      return 'accepted' as const
    }
  }
  pendingOperations.delete(key)
  return 'dropped' as const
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
