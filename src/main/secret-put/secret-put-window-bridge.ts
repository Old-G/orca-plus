// Custom build (secret-put, C6): main's side of the secret window. main asks the trusted main window
// to show a prompt; the window answers once over `secretPut:answer`. Only that answer carries the
// value, and it goes from here to the caller's write — nothing in this file logs or stores it.
import { randomUUID } from 'node:crypto'
import {
  app,
  BrowserWindow,
  ipcMain,
  Notification,
  webContents,
  type IpcMainInvokeEvent
} from 'electron'
import {
  SECRET_PUT_WAIT_MS,
  type SecretPutAnswer,
  type SecretPutPrompt
} from '../../shared/secret-put'
import type { SecretPutAsk } from './secret-put-service'

type Pending = { settle: (answer: SecretPutAsk | Error) => void }

let trustedWebContentsId: number | null = null
let registered = false
const pending = new Map<string, Pending>()

export function setTrustedSecretPutWebContentsId(id: number | null): void {
  trustedWebContentsId = id
}

function isAnswer(value: unknown): value is SecretPutAnswer {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const record = value as Record<string, unknown>
  return (
    typeof record.requestId === 'string' &&
    (typeof record.value === 'string' || record.cancelled === true)
  )
}

export function registerSecretPutWindowBridge(): void {
  if (registered) {
    return
  }
  registered = true
  ipcMain.handle('secretPut:answer', (event: IpcMainInvokeEvent, answer: unknown): boolean => {
    // Why: only the main window answers; a webview or another window cannot fill a secret.
    if (trustedWebContentsId === null || event.sender.id !== trustedWebContentsId) {
      return false
    }
    if (!isAnswer(answer)) {
      return false
    }
    const entry = pending.get(answer.requestId)
    if (!entry) {
      return false
    }
    entry.settle('value' in answer ? { kind: 'value', value: answer.value } : { kind: 'cancelled' })
    return true
  })
}

function callOwner(target: Electron.WebContents, prompt: SecretPutPrompt): void {
  const window = BrowserWindow.fromWebContents(target)
  if (window?.isFocused()) {
    return
  }
  // Why: an agent waits on this; the owner may be in another app. Name and project only.
  if (process.platform === 'darwin') {
    app.dock?.bounce('informational')
  }
  if (Notification.isSupported()) {
    const note = new Notification({
      title: 'Orca+: a secret is asked',
      body: `${prompt.name} for ${prompt.project}`
    })
    note.on('click', () => {
      window?.show()
      window?.focus()
    })
    note.show()
  }
}

/** Shows the window's prompt and waits for the owner, at most SECRET_PUT_WAIT_MS. */
export function askOwnerForSecret(
  prompt: Omit<SecretPutPrompt, 'requestId'>,
  waitMs: number = SECRET_PUT_WAIT_MS
): Promise<SecretPutAsk> {
  const target =
    trustedWebContentsId === null ? undefined : webContents.fromId(trustedWebContentsId)
  if (!target || target.isDestroyed()) {
    return Promise.reject(new Error('The Orca+ window is not open: the secret cannot be asked.'))
  }
  const requestId = randomUUID()
  const full: SecretPutPrompt = { ...prompt, requestId }
  return new Promise<SecretPutAsk>((resolve, reject) => {
    const onGone = (): void =>
      settle(new Error('The Orca+ window reloaded or closed before the answer.'))
    const timer = setTimeout(() => settle({ kind: 'timeout' }), waitMs)
    function settle(answer: SecretPutAsk | Error): void {
      if (!pending.delete(requestId)) {
        return
      }
      clearTimeout(timer)
      target?.off('did-start-loading', onGone)
      target?.off('destroyed', onGone)
      if (!target?.isDestroyed()) {
        // Why: a timeout or a closed request must take the prompt off the screen too.
        target?.send('secretPut:close', requestId)
      }
      if (answer instanceof Error) {
        reject(answer)
      } else {
        resolve(answer)
      }
    }
    pending.set(requestId, { settle })
    target.once('did-start-loading', onGone)
    target.once('destroyed', onGone)
    target.send('secretPut:prompt', full)
    callOwner(target, full)
  })
}
