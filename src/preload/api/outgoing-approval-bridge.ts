import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const outgoingApprovalApi = {
  decide: (draftId, outcome, editedText, choice) =>
    ipcRenderer.invoke('outgoingApproval:decide', draftId, outcome, editedText, choice),
  options: (draftId) => ipcRenderer.invoke('outgoingApproval:options', draftId),
  settleAgentDraft: (draftId, outcome) =>
    ipcRenderer.invoke('outgoingApproval:settleAgentDraft', draftId, outcome),
  phoneDraftSending: (draftId) => ipcRenderer.invoke('outgoingApproval:phoneDraftSending', draftId),
  sendPhoneDraft: (draftId, worktreeId, prompt, name) =>
    ipcRenderer.invoke('outgoingApproval:sendPhoneDraft', draftId, worktreeId, prompt, name),
  answerPermission: (draftId, outcome, text, hqPath) =>
    ipcRenderer.invoke('outgoingApproval:answerPermission', draftId, outcome, text, hqPath)
} satisfies PreloadApi['outgoingApproval']
