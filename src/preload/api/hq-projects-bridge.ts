import { ipcRenderer } from 'electron'
import type { HqDesktopPress } from '../../shared/rpc-contract/hq-projects-params'
import type { PreloadApi } from '../api-types'

/** The main process counts a press until this window takes it: its phone may be unpaired meanwhile. */
const onHandedPress = <T>(channel: string, listener: (request: T) => void): (() => void) => {
  const handler = (_event: unknown, sent: { pressId: string; request: T }): void =>
    void ipcRenderer
      .invoke('hqProjects:claimPress', sent.pressId)
      .then((mine: boolean) => mine && listener(sent.request))
      .catch((cause: unknown) => console.warn('[hq-phone-press]', cause))
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

type HqDesktopPressSent = { id: string; key: string; press: HqDesktopPress }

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
  onRunRequest: (listener) => onHandedPress('hqProjects:runRequest', listener),
  autoEffortKeyStatus: () => ipcRenderer.invoke('hqProjects:autoEffortKeyStatus'),
  onReopenChat: (listener) => {
    const handler = (_event: unknown, request: { sessionId: string; worktreeId: string }): void =>
      listener(request)
    ipcRenderer.on('hqProjects:reopenChat', handler)
    return () => ipcRenderer.removeListener('hqProjects:reopenChat', handler)
  },
  onAskHq: (listener) => onHandedPress('hqProjects:askHq', listener),
  onPress: (listener) => {
    const run = async ({ id, key, press }: HqDesktopPressSent): Promise<void> => {
      if (!(await ipcRenderer.invoke('hqProjects:claimPress', id))) {
        return
      }
      const error = await listener({ key, press }).catch((cause: unknown) => String(cause))
      await ipcRenderer.invoke('hqProjects:ranPress', { id, error: error?.slice(0, 2000) ?? null })
    }
    const handler = (_event: unknown, sent: HqDesktopPressSent): void =>
      void run(sent).catch((cause: unknown) => console.warn('[hq-phone-press]', cause))
    ipcRenderer.on('hqProjects:press', handler)
    return () => ipcRenderer.removeListener('hqProjects:press', handler)
  }
} satisfies PreloadApi['hqProjects']
