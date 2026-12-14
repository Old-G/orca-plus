// Custom build (agent-focus): main asks the window to show one chat and waits for the reply.
import { ipcRenderer } from 'electron'
import type {
  AgentChatFocusReply,
  AgentChatFocusRequest
} from '../../../shared/agent-conversations/agent-chat-focus'
import type { PreloadApi } from '../../api-types'

export const uiAgentChatFocusApi = {
  onFocusAgentChat: (callback: (data: AgentChatFocusRequest) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: AgentChatFocusRequest) =>
      callback(data)
    ipcRenderer.on('ui:focusAgentChat', listener)
    return () => ipcRenderer.removeListener('ui:focusAgentChat', listener)
  },
  replyAgentChatFocus: (reply: AgentChatFocusReply): void => {
    ipcRenderer.send('ui:agentChatFocusReply', reply)
  }
} satisfies Partial<PreloadApi['ui']>
