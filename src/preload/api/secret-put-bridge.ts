// Custom build (secret-put, C6): see secret-put-api.ts. Nothing here logs or keeps the value.
import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'
import type { SecretPutPrompt } from '../../shared/secret-put'

export const secretPutApi = {
  onPrompt: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, prompt: SecretPutPrompt): void =>
      callback(prompt)
    ipcRenderer.on('secretPut:prompt', listener)
    return () => ipcRenderer.removeListener('secretPut:prompt', listener)
  },
  onClose: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: string): void =>
      callback(requestId)
    ipcRenderer.on('secretPut:close', listener)
    return () => ipcRenderer.removeListener('secretPut:close', listener)
  },
  answer: (answer) => ipcRenderer.invoke('secretPut:answer', answer)
} satisfies PreloadApi['secretPut']
