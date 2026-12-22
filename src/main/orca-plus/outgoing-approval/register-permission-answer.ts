import { ipcMain } from 'electron'
import { getHqThreads } from '../../hq-journal/hq-journal-threads'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { PulseDb } from '../pulse/pulse-db'
import { createPermissionCourier } from './outgoing-permission-delivery'
import { permissionTurnState, withdrawPermissionTurn } from './permission-turn-state'

const RETRY_MS = 20_000

export function registerPermissionAnswer(pulseDb: () => PulseDb): void {
  const courier = createPermissionCourier({
    pulse: pulseDb,
    send: async (sessionId, text, operationId) => {
      const threads = getHqThreads()
      if (!threads) {
        throw new Error('HQ chats are not ready yet.')
      }
      // Why (Codex 19.12): one fixed caller, so a retry under the same id sends the same prompt.
      await threads.send(
        {},
        { address: sessionId, text, onClosed: 'revive', exact: true, operationId }
      )
    },
    state: permissionTurnState,
    withdraw: withdrawPermissionTurn,
    wait: () => new Promise((resolve) => setTimeout(resolve, RETRY_MS))
  })

  const ready = setInterval(() => {
    if (getHqThreads() && getStructuredAgentSessionHost()) {
      clearInterval(ready)
      courier.resume()
    }
  }, 2_000)
  ready.unref?.()

  // Custom build (agent-permission, Codex 19.12 P1): the owner's answer to a chat's go-ahead request is
  // saved here before the window hears back; its delivery goes on without the window.
  ipcMain.handle(
    'outgoingApproval:answerPermission',
    (_event, id: unknown, outcome: unknown, text: unknown) => {
      if (
        typeof id !== 'string' ||
        (outcome !== 'approved' && outcome !== 'rejected' && outcome !== 'again') ||
        typeof text !== 'string'
      ) {
        throw new Error('outgoingApproval:answerPermission needs a draft id, an outcome and a text')
      }
      courier.answer(id, outcome, text)
      return true
    }
  )
}
