import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const hqProjectsApi = {
  list: () => ipcRenderer.invoke('hqProjects:list'),
  wikiTree: () => ipcRenderer.invoke('hqProjects:wikiTree'),
  wikiPage: (path) => ipcRenderer.invoke('hqProjects:wikiPage', path),
  reports: () => ipcRenderer.invoke('hqProjects:reports'),
  publishChatList: (items) => ipcRenderer.invoke('hqProjects:publishChatList', items),
  publishBoard: (board) => ipcRenderer.invoke('hqProjects:publishBoard', board),
  map: () => ipcRenderer.invoke('hqProjects:map'),
  projectDiagram: (repoId) => ipcRenderer.invoke('hqProjects:projectDiagram', repoId),
  reviews: (refresh) => ipcRenderer.invoke('hqProjects:reviews', refresh === true),
  gitState: (paths) => ipcRenderer.invoke('hqProjects:gitState', paths),
  draftTaskQuestions: (task) => ipcRenderer.invoke('hqProjects:draftTaskQuestions', task),
  voiceRewrite: (request) => ipcRenderer.invoke('hqProjects:voiceRewrite', request),
  saveIdea: (request) => ipcRenderer.invoke('hqProjects:saveIdea', request),
  createVoiceTask: (request) => ipcRenderer.invoke('hqProjects:createVoiceTask', request),
  readAloudSpeech: (request) => ipcRenderer.invoke('hqProjects:readAloudSpeech', request),
  slackDrafts: () => ipcRenderer.invoke('hqProjects:slackDrafts'),
  rejectSlackDraft: (ref) => ipcRenderer.invoke('hqProjects:rejectSlackDraft', ref),
  createSlackDraftTask: (draft) => ipcRenderer.invoke('hqProjects:createSlackDraftTask', draft),
  answerSlackDraft: (ref) => ipcRenderer.invoke('hqProjects:answerSlackDraft', ref),
  editSlackDraft: (edit) => ipcRenderer.invoke('hqProjects:editSlackDraft', edit),
  takeSlackDraft: (ref) => ipcRenderer.invoke('hqProjects:takeSlackDraft', ref),
  restoreSlackDraft: (ref) => ipcRenderer.invoke('hqProjects:restoreSlackDraft', ref),
  startProjectLead: (ref) => ipcRenderer.invoke('hqProjects:startProjectLead', ref),
  startClickUpReview: (ref) => ipcRenderer.invoke('hqProjects:startClickUpReview', ref),
  mayCloseChat: (ref) => ipcRenderer.invoke('hqProjects:mayCloseChat', ref),
  shownChats: (tabIds) => ipcRenderer.invoke('hqProjects:shownChats', tabIds),
  chatRoles: (sessionIds) => ipcRenderer.invoke('hqProjects:chatRoles', sessionIds),
  draftClickUpReply: (ref) => ipcRenderer.invoke('hqProjects:draftClickUpReply', ref),
  sendClickUpReply: (reply) => ipcRenderer.invoke('hqProjects:sendClickUpReply', reply),
  onRunRequest: (listener) => {
    const handler = (_event: unknown, request: { id: string; action: 'do' | 'answer' }): void =>
      listener(request)
    ipcRenderer.on('hqProjects:runRequest', handler)
    return () => ipcRenderer.removeListener('hqProjects:runRequest', handler)
  },
  onRunBellAction: (listener) => {
    const handler = (_event: unknown, request: { itemId: string; actionId: string }): void =>
      listener(request)
    ipcRenderer.on('hqProjects:runBellAction', handler)
    return () => ipcRenderer.removeListener('hqProjects:runBellAction', handler)
  },
  autoEffortKeyStatus: () => ipcRenderer.invoke('hqProjects:autoEffortKeyStatus'),
  onReopenChat: (listener) => {
    const handler = (_event: unknown, request: { sessionId: string; worktreeId: string }): void =>
      listener(request)
    ipcRenderer.on('hqProjects:reopenChat', handler)
    return () => ipcRenderer.removeListener('hqProjects:reopenChat', handler)
  },
  onAskHq: (listener) => {
    const handler = (_event: unknown, request: { text: string }): void => listener(request)
    ipcRenderer.on('hqProjects:askHq', handler)
    return () => ipcRenderer.removeListener('hqProjects:askHq', handler)
  },
  onRunReportDecisions: (listener) => {
    const handler = (
      _event: unknown,
      { id, path, text }: { id: string; path: string; text: string }
    ): void =>
      void listener({ path, text })
        .catch((error: unknown) => String(error))
        .then((error) => ipcRenderer.invoke('hqProjects:ranReportDecisions', { id, error }))
    ipcRenderer.on('hqProjects:runReportDecisions', handler)
    return () => ipcRenderer.removeListener('hqProjects:runReportDecisions', handler)
  }
} satisfies PreloadApi['hqProjects']
