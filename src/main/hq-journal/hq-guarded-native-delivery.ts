import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { sendAgentTurn } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { chatFolderGone, chatFolderReachable } from '../orca-plus/waiting-replies/chat-folder-gone'
import type { RelayDeps } from './hq-parent-reports'

export function guardedNativeDelivery(
  source: 'hq-worker-report' | 'hq-chat-send',
  log: (message: string) => void = (message) => console.warn(`[${source}]`, message)
): Required<Pick<RelayDeps, 'receipt' | 'deliver'>> {
  const callerKey = (sessionId: string) => `trusted-local:${source}:${sessionId}`
  return {
    receipt: async (operationId) => {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return null
      }
      const read = await host.deps.store.readCommandReceipt({ kind: 'global' }, operationId)
      if (read.verdict === 'absent') {
        return null
      }
      if (
        read.verdict !== 'readable' ||
        read.receipt.status !== 'accepted' ||
        read.receipt.method !== 'agentSession.send' ||
        read.receipt.callerKey !== callerKey(read.receipt.sessionId)
      ) {
        throw new Error('Cannot verify the previous report admission.')
      }
      const { sessionId, acceptedAt, result } = read.receipt
      return {
        sessionId,
        at: acceptedAt,
        kind: result.kind === 'queued-draft' ? 'queued' : 'journaled'
      }
    },
    deliver: async (sessionId, prompt, operationId, validate) => {
      const host = getStructuredAgentSessionHost()
      // Custom build (T38): the host would take the turn and fail its start; nothing reads that later.
      if (
        !host ||
        chatFolderGone(host, sessionId) ||
        !(await chatFolderReachable(host, sessionId))
      ) {
        return false
      }
      const fence = host.deps.store.getRecord(sessionId)?.lease.runtimeFence
      if (!fence || !host.tabs.isSessionTabVisible(sessionId)) {
        return false
      }
      const check = () => {
        validate()
        if (!host.tabs.isSessionTabVisible(sessionId)) {
          throw new Error('The supervising chat is closed.')
        }
      }
      const outcome = await sendAgentTurn({
        kind: 'structured-session',
        host,
        sessionId,
        callerKey: callerKey(sessionId),
        admissionOnly: true,
        turn: {
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: prompt }] },
          operationId,
          expectedRuntimeFence: fence,
          delivery: 'queue',
          beforeRun: check,
          admitting: check
        }
      })
      if (outcome.kind === 'refused') {
        log(`${sessionId} refused: ${outcome.refusal.code}`)
        return false
      }
      return { sessionId, at: Date.now(), kind: outcome.kind === 'queued' ? 'queued' : 'journaled' }
    }
  }
}
