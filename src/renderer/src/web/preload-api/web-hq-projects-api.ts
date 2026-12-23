// Custom build (hq): HQ's reads in the paired web client, through the hqProjects.* runtime RPC, and
// ClickUp (the Mac holds the token), whose methods take the same params as the clickup.* RPC.
import type { PreloadApi } from '../../../../preload/api-types'
import { loadRuntimeHqSettings } from './web-hq-settings'
import { createRuntimeNamespaceApi } from './web-review-api'
import { callRuntimeResult } from '../runtime/client/web-runtime-calls'

// Why: the all-projects map renders through archify on the Mac for up to two minutes.
const MAP_TIMEOUT_MS = 150_000
// Why: the Mac's Claude run is capped at 60 s.
const QUESTIONS_TIMEOUT_MS = 75_000

export function createWebHqProjectsApi(): Pick<PreloadApi, 'hqProjects' | 'clickup'> {
  return {
    clickup: createRuntimeNamespaceApi('clickup'),
    hqProjects: {
      list: () => callRuntimeResult('hqProjects.list'),
      wikiTree: () => callRuntimeResult('hqProjects.wikiTree'),
      wikiPage: (path) => callRuntimeResult('hqProjects.wikiPage', { path }),
      reports: () => callRuntimeResult('hqProjects.reports'),
      // Custom build (hq-reports): the chat that carries out the decisions starts in the Mac's window.
      reportDecisionsOnDesktop: (request) =>
        callRuntimeResult('hqProjects.reportDecisionsOnDesktop', request),
      map: () => callRuntimeResult('hqProjects.map', undefined, MAP_TIMEOUT_MS),
      projectDiagram: (repoId) => callRuntimeResult('hqProjects.projectDiagram', { repoId }),
      reviews: (refresh) => callRuntimeResult('hqProjects.reviews', { refresh: refresh === true }),
      gitState: (paths) => callRuntimeResult('hqProjects.gitState', { paths }),
      draftTaskQuestions: (task) =>
        callRuntimeResult('hqProjects.draftTaskQuestions', task, QUESTIONS_TIMEOUT_MS),
      // Custom build (hq-voice-prompts): the web client has no dictation to rewrite.
      voiceRewrite: (request) => callRuntimeResult('hqProjects.voiceRewrite', request),
      saveIdea: (request) => callRuntimeResult('hqProjects.saveIdea', request),
      createVoiceTask: (request) => callRuntimeResult('hqProjects.createVoiceTask', request),
      readAloudSpeech: async () => ({ ok: false, error: 'no-key' }),
      slackDrafts: () => callRuntimeResult('hqProjects.slackDrafts'),
      rejectSlackDraft: (ref) => callRuntimeResult('hqProjects.rejectSlackDraft', ref),
      createSlackDraftTask: (draft) => callRuntimeResult('hqProjects.createSlackDraftTask', draft),
      answerSlackDraft: (ref) => callRuntimeResult('hqProjects.answerSlackDraft', ref),
      editSlackDraft: (edit) => callRuntimeResult('hqProjects.editSlackDraft', edit),
      takeSlackDraft: (ref) => callRuntimeResult('hqProjects.takeSlackDraft', ref),
      restoreSlackDraft: (ref) => callRuntimeResult('hqProjects.restoreSlackDraft', ref),
      draftClickUpReply: (ref) => callRuntimeResult('hqProjects.draftClickUpReply', ref),
      sendClickUpReply: (reply) => callRuntimeResult('hqProjects.sendClickUpReply', reply),
      // Custom build (chat-kept-while-shown): the Mac's cleanup leaves the chats shown here open.
      shownChats: async (tabIds) => {
        // Why: the RPC takes up to 32; more would be refused whole.
        await callRuntimeResult('hqProjects.shownChats', {
          tabIds: tabIds.slice(0, 32),
          focused: document.visibilityState === 'visible' && document.hasFocus()
        })
      },
      settings: () => loadRuntimeHqSettings()
    }
  }
}
