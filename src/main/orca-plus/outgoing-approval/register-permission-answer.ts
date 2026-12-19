import { ipcMain } from 'electron'
import { getHqThreads } from '../../hq-journal/hq-journal-threads'
import type { PulseDb } from '../pulse/pulse-db'
import { answerAgentPermission } from './outgoing-permission-delivery'

export function registerPermissionAnswer(pulseDb: () => PulseDb): void {
  // Custom build (agent-permission, Codex 19.12 P1): the owner's answer to a chat's go-ahead request,
  // saved and delivered here in one step, so a lost window or a retry never sends it twice.
  ipcMain.handle(
    'outgoingApproval:answerPermission',
    async (_event, id: unknown, outcome: unknown, text: unknown) => {
      if (
        typeof id !== 'string' ||
        (outcome !== 'approved' && outcome !== 'rejected') ||
        typeof text !== 'string'
      ) {
        throw new Error('outgoingApproval:answerPermission needs a draft id, an outcome and a text')
      }
      await answerAgentPermission(
        {
          pulse: pulseDb(),
          send: async (sessionId, message, operationId) => {
            const threads = getHqThreads()
            if (!threads) {
              throw new Error('HQ chats are not ready yet; press it again in a moment.')
            }
            // Why (Codex 19.12): one fixed caller, so a retry under the same id sends the same prompt.
            await threads.send(
              {},
              {
                address: sessionId,
                text: message,
                onClosed: 'revive',
                exact: true,
                operationId
              }
            )
          }
        },
        id,
        outcome,
        text
      )
      return true
    }
  )
}
