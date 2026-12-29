import { ipcMain } from 'electron'
import { getHqThreads } from '../../hq-journal/hq-journal-threads'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { boardPhonePaired } from '../../runtime/rpc/server/runtime-rpc-device-key-registration'
import { mainProcessState } from '../../startup/main-process-state'
import type { PulseDb } from '../pulse/pulse-db'
import { phonePressHolds, type PhonePaired } from './board-phone'
import type { BoardAskHost } from './board-ask'
import { isPhoneDraftSending, sendPhoneDraft } from './phone-draft-send'
import {
  getHqOwnerWords,
  getPhoneDraftChats,
  provideHqOwnerWordsDrafts
} from '../../hq-journal/hq-owner-words-registry'
import { wordsStanding } from '../../hq-journal/hq-owner-words-attempt'
import { createPermissionCourier, settleAgentDraft } from './outgoing-permission-delivery'
import { guardAnswer, phoneMayAnswer } from './permission-phone'
import { permissionTurnState, withdrawPermissionTurn } from './permission-turn-state'

const RETRY_MS = 20_000

const paired: PhonePaired = (deviceId, pairedAt) =>
  boardPhonePaired(mainProcessState.core.runtimeRpc?.getDeviceRegistry(), deviceId, pairedAt)

export function registerPermissionAnswer(
  pulseDb: () => PulseDb
): Pick<BoardAskHost, 'answer' | 'words'> {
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
    standing: (sessionId, operationId) =>
      wordsStanding(async () => {
        const host = getStructuredAgentSessionHost()
        return host ? host.reads.sendAnswer(sessionId, operationId) : { kind: 'unreadable' }
      }),
    onlyWhile: guardAnswer,
    phoneMay: phoneMayAnswer(pulseDb, () => mainProcessState.core.runtimeRpc),
    deciding: (draftId) => getHqOwnerWords()?.deciding(draftId) ?? false,
    wait: () => new Promise((resolve) => setTimeout(resolve, RETRY_MS))
  })

  // Custom build (hq-owner-words): a request no chat made is decided once a chat has the owner's note.
  provideHqOwnerWordsDrafts({
    undecided: (draftId) => pulseDb().getDraft(draftId)?.status === 'pending',
    phoneHolds: (phone, draftId) => phonePressHolds(pulseDb(), phone, draftId, paired),
    decide: (draftId, outcome) => {
      if (pulseDb().getDraft(draftId)?.status === 'pending') {
        settleAgentDraft(pulseDb(), draftId, outcome)
      }
      // Why read back: it may have been decided elsewhere while the note was on its way.
      return pulseDb().getDraft(draftId)?.status === 'rejected' ? 'dropped' : 'done'
    }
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
  ipcMain.handle(
    'outgoingApproval:phoneDraftSending',
    (_event, id: unknown) => typeof id === 'string' && isPhoneDraftSending(id)
  )
  // Custom build (hq-phone-press): the window found the card; the text goes from here (phone-draft-send).
  ipcMain.handle(
    'outgoingApproval:sendPhoneDraft',
    async (_event, draftId: unknown, worktreeId: unknown, prompt: unknown, name: unknown) => {
      if (
        typeof draftId !== 'string' ||
        typeof worktreeId !== 'string' ||
        typeof prompt !== 'string' ||
        typeof name !== 'string'
      ) {
        throw new Error('outgoingApproval:sendPhoneDraft needs a draft, a workspace and a text')
      }
      const chats = getPhoneDraftChats()
      return chats
        ? sendPhoneDraft(pulseDb(), paired, chats, { draftId, worktreeId, prompt, name })
        : { ok: false, message: 'HQ+ is still starting; nothing was sent. Try again in a moment.' }
    }
  )
  return {
    answer: courier.answer,
    words: async (input) => {
      const words = getHqOwnerWords()
      if (!words) {
        throw new Error('HQ+ is still starting; nothing was sent. Try again in a moment.')
      }
      return words.answer(input)
    }
  }
}
