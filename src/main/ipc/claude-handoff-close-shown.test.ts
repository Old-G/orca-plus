// Custom build (chat-kept-while-shown, owner 10.12): an automatic close leaves a chat a window shows; the
// owner's own close (a handoff he started with the old chat closing) closes it regardless.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  mayClose: vi.fn(
    async (_id: string, _reason: string, stays?: () => Promise<boolean>) =>
      ({ ok: !(await stays?.()) }) as { ok: boolean }
  ),
  windows: 1,
  waits: null as string | null,
  turn: false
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

vi.mock('../hq-sessions/hq-chat-queue', () => ({
  hqChatHold: async () =>
    mocks.waits
      ? { why: mocks.waits, waiting: 1 }
      : mocks.turn
        ? { why: 'its turn has not ended', waiting: 0 }
        : null
}))

import { closeHqNativeChat } from './claude-handoff'
import { closeHandedOffChat } from '../claude-handoff/claude-handoff-close-chat'
import { hqShownChats } from '../hq-sessions/hq-shown-chats'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const runtime = {
  parts: {
    tabClose: {
      closeMobileSessionTab: vi.fn(async () => {
        throw new Error('not published here')
      })
    }
  }
} as unknown as OrcaRuntimeService
const TAB = 'structured-agent-session-old'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.windows = 1
  mocks.waits = null
  mocks.turn = false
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
    expect(mocks.mayClose).toHaveBeenCalledOnce()
    expect(mocks.send).toHaveBeenCalledWith('claudeHandoff:closeChat', TAB)
  })

  it.each([
    ['with a message waiting in it', () => (mocks.waits = 'undelivered: 1 in its queue')],
    ['mid-turn', () => (mocks.turn = true)]
  ])('no close takes a chat %s: not a sweep’s, a reassign’s or a handoff’s', async (_, begin) => {
    begin()
    const from = { worktreeId: 'r::/w', tabId: TAB, tabWorktreeId: 'r::/w' }
    expect(await closeHqNativeChat(runtime, 'old', 'r::/w', { unlessShown: true })).toBe(false)
    expect(await closeHqNativeChat(runtime, 'old', 'r::/w')).toBe(false)
    expect(await closeHandedOffChat(runtime, from, 'structured-agent-session-next')).toBe(false)
    expect(mocks.mayClose).not.toHaveBeenCalled()
    expect(runtime.parts.tabClose.closeMobileSessionTab).not.toHaveBeenCalled()
  })

  it('a turn that starts, or a message that comes, while the journal is read keeps the chat', async () => {
    const meanwhile = async (change: () => void): Promise<boolean> => {
      mocks.mayClose.mockImplementationOnce(async (_id, _reason, stays) => {
        change()
        return { ok: !(await stays?.()) }
      })
      return closeHqNativeChat(runtime, 'old', 'r::/w')
    }
    expect(await meanwhile(() => (mocks.turn = true))).toBe(false)
    mocks.turn = false
    expect(await meanwhile(() => (mocks.waits = 'undelivered: 1 in its queue'))).toBe(false)
    expect(runtime.parts.tabClose.closeMobileSessionTab).not.toHaveBeenCalled()
  })

  it('a journal that fails holds no chat, and hides nothing that came meanwhile', async () => {
    mocks.mayClose.mockImplementationOnce(async () => {
      mocks.waits = 'undelivered: 1 in its queue'
      throw new Error('the journal is busy')
    })
    expect(await closeHqNativeChat(runtime, 'old', 'r::/w')).toBe(false)
    mocks.waits = null
    mocks.mayClose.mockRejectedValueOnce(new Error('the journal is busy'))
    expect(await closeHqNativeChat(runtime, 'old', 'r::/w')).toBe(true)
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
