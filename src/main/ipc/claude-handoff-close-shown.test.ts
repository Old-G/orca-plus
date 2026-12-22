// Custom build (chat-kept-while-shown, owner 10.12): an automatic close leaves a chat a window shows; the
// owner's own close (a handoff he started with the old chat closing) closes it regardless.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  mayClose: vi.fn(async () => ({ ok: true })),
  windows: 1,
  waits: null as string | null
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  ipcMain: { handle: vi.fn() },
  BrowserWindow: {
    getAllWindows: () =>
      Array.from({ length: mocks.windows }, () => ({
        isDestroyed: () => false,
        webContents: { send: mocks.send }
      }))
  }
}))
vi.mock('../hq-sessions/hq-sessions', () => ({
  getHqSessions: () => ({ mayClose: mocks.mayClose })
}))

vi.mock('../hq-sessions/hq-chat-queue', () => ({ hqQueueHold: async () => mocks.waits }))

import { closeHqNativeChat } from './claude-handoff'
import { closeHandedOffChat } from '../claude-handoff/claude-handoff-close-chat'
import { hqShownChats } from '../hq-sessions/hq-shown-chats'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const runtime = {
  closeMobileSessionTab: vi.fn(async () => {
    throw new Error('not published here')
  })
} as unknown as OrcaRuntimeService
const TAB = 'structured-agent-session-old'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.windows = 1
  mocks.waits = null
  hqShownChats.forget('window:1')
})

describe('closeHqNativeChat while the chat is shown', () => {
  it('an automatic close keeps a shown chat open and writes no close row', async () => {
    hqShownChats.report('window:1', [TAB])
    expect(await closeHqNativeChat(runtime, 'old', 'r::/w', { unlessShown: true })).toBe(false)
    expect(mocks.mayClose).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('the same close goes through once no window shows the chat', async () => {
    hqShownChats.report('window:1', [])
    expect(await closeHqNativeChat(runtime, 'old', 'r::/w', { unlessShown: true })).toBe(true)
    expect(mocks.mayClose).toHaveBeenCalledWith('old', 'handoff')
    expect(mocks.send).toHaveBeenCalledWith('claudeHandoff:closeChat', TAB)
  })

  it('no close takes a chat with a message waiting in it: not a sweep’s, a reassign’s or a handoff’s', async () => {
    mocks.waits = 'undelivered: 1 in its queue'
    const from = { worktreeId: 'r::/w', tabId: TAB, tabWorktreeId: 'r::/w' }
    expect(await closeHqNativeChat(runtime, 'old', 'r::/w', { unlessShown: true })).toBe(false)
    expect(await closeHqNativeChat(runtime, 'old', 'r::/w')).toBe(false)
    expect(await closeHandedOffChat(runtime, from, 'structured-agent-session-next')).toBe(false)
    expect(mocks.mayClose).not.toHaveBeenCalled()
    expect(runtime.closeMobileSessionTab).not.toHaveBeenCalled()
  })

  it('says so when neither the runtime nor a window could close the chat', async () => {
    mocks.windows = 0
    expect(await closeHqNativeChat(runtime, 'old', 'r::/w')).toBe(false)
  })

  it('the owner’s close closes a shown chat at once', async () => {
    hqShownChats.report('window:1', [TAB])
    expect(await closeHqNativeChat(runtime, 'old', 'r::/w')).toBe(true)
    expect(mocks.send).toHaveBeenCalledWith('claudeHandoff:closeChat', TAB)
  })
})
