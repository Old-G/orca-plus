import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'
import { readPulseBellChange } from '../../shared/pulse-bell-change'

export const pulseBellApi = {
  incomingReview: (request) => ipcRenderer.invoke('pulseBell:incomingReview', request),
  brainAvailable: (room) => ipcRenderer.invoke('pulseBell:brainAvailable', room),
  brainStep: (room, workId, question, page) =>
    ipcRenderer.invoke('pulseBell:brainStep', room, workId, question, page),
  slackWork: (input) => ipcRenderer.invoke('slack:work', input),
  boardGrant: (id, pairedAt, allow) =>
    ipcRenderer.invoke('pulseBell:boardGrant', id, pairedAt, allow),
  reviewWork: (input) => ipcRenderer.invoke('pulseBell:reviewWork', input),
  list: () => ipcRenderer.invoke('pulseBell:list'),
  markRead: (ids, refs) => ipcRenderer.invoke('pulseBell:markRead', ids, refs),
  markDone: (id, action, confirmedRef) =>
    ipcRenderer.invoke('pulseBell:markDone', id, action, confirmedRef),
  syncKind: (kind, items) => ipcRenderer.invoke('pulseBell:syncKind', kind, items),
  passWaitingReply: (waitingId, replyTs, expectedSessionId) =>
    ipcRenderer.invoke('hqWaitingReply:pass', waitingId, replyTs, expectedSessionId),
  skipWaitingReply: (waitingId, replyTs, delivered, to) =>
    ipcRenderer.invoke('hqWaitingReply:skip', waitingId, replyTs, delivered, to ?? null),
  sendToChat: (sessionId, prompt, chosen) =>
    ipcRenderer.invoke('hqIntake:sendToSession', sessionId, prompt, chosen),
  prepareIntakeStart: (worktreeId, prompt, chosen) =>
    ipcRenderer.invoke('hqIntake:prepareStart', worktreeId, prompt, chosen),
  sendIntakeToProject: (slug, chosen) => ipcRenderer.invoke('hqIntake:sendToProject', slug, chosen),
  sendIntakeToProjects: (slugs, chosen) =>
    ipcRenderer.invoke('hqIntake:sendToProjects', slugs, chosen),
  intakeCardParts: (chosen) => ipcRenderer.invoke('hqIntake:cardParts', chosen),
  leaveIntakeCardPart: (slug, chosen) =>
    ipcRenderer.invoke('hqIntake:leaveCardPart', slug, chosen),
  projectLeadStates: (slugs, chosen) =>
    ipcRenderer.invoke('hqIntake:projectLeadStates', slugs, chosen),
  intakeThread: (channel, threadTs, own) =>
    ipcRenderer.invoke('hqIntake:thread', channel, threadTs, own),
  keepIntakeInNotes: (itemId, project, note, confirmedRef) =>
    ipcRenderer.invoke('hqIntake:later', itemId, project, note, confirmedRef),
  closeIntake: (itemId, action, resolution, sessionId, confirmedRef) =>
    ipcRenderer.invoke(
      'hqIntake:close',
      itemId,
      action,
      resolution,
      sessionId ?? null,
      confirmedRef ?? null
    ),
  setRouterMode: (mode) => ipcRenderer.invoke('hqRouter:setMode', mode),
  setRouterEngine: (engine) => ipcRenderer.invoke('hqRouter:setEngine', engine),
  routeLink: (url) => ipcRenderer.invoke('hqRouter:routeLink', url),
  routeText: (text) => ipcRenderer.invoke('hqRouter:routeText', text),
  onChanged: (callback) => {
    // Custom build (p1c-feed-delta): what the writes touched rides along; a listener may ignore it.
    const listener = (_event: unknown, change: unknown): void =>
      callback(readPulseBellChange(change) ?? undefined)
    ipcRenderer.on('pulseBell:changed', listener)
    return () => ipcRenderer.removeListener('pulseBell:changed', listener)
  }
} satisfies PreloadApi['pulseBell']
