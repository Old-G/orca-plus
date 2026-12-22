// Custom build (chat-kept-while-shown, owner 10.12): an automatic close leaves a chat a window shows; the
// owner's own close (a handoff he started with the old chat closing) closes it regardless.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  mayClose: vi.fn(async () => ({ ok: true })),
  windows: 1,
  tookOver: [] as string[]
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
  getHqSessions: () => ({
    mayClose: mocks.mayClose,
    closeTakenOver: async (_from: string, to: string, close: () => Promise<boolean>) => {
      mocks.tookOver.push(to)
      return close()
    }
  })
}))

import { closeHqNativeChat } from './claude-handoff'
import { closeReassignedLead } from '../claude-handoff/claude-handoff-close-chat'
import { hqShownChats } from '../hq-sessions/hq-shown-chats'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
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

describe('closing the Lead `orca hq reassign` replaced', () => {
  it('its queue goes to the chat that leads now, and a Lead whose team came back stays', async () => {
    const db = new PulseDb(':memory:')
    const note = (sessionId: string, parentSessionId: string | null = null): void =>
      void db.noteSessions([
        {
          sessionId,
          address: `acme/${sessionId}`,
          agent: 'claude',
          worktreeId: 'r::/w',
          workspace: 'room',
          project: 'acme',
          state: 'working',
          contextPct: null,
          taskRef: null,
          parentSessionId,
          at: 1
        }
      ])
    const reassign = (from: string, to: string, at: number): void =>
      db.chats.moveLead({
        chat: 'acme/worker',
        sessionId: 'worker',
        fromLead: `acme/${from}`,
        toLead: `acme/${to}`,
        toSessionId: to,
        whole: true,
        at
      })
    const withPulse = {
      ...runtime,
      pulseChats: () => db.chats,
      pulseGetSession: (sessionId: string) => db.getSession(sessionId),
      pulseLiveSessionOf: (sessionId: string) => db.chats.liveSessionOf(sessionId)
    } as unknown as OrcaRuntimeService
    const close = (): Promise<boolean> => closeReassignedLead(withPulse, 'old', 'r::/w')
    for (const sessionId of ['old', 'next', 'worker']) {
      note(sessionId)
    }

    reassign('old', 'next', 2)
    expect(await close()).toBe(true)
    // It handed off while the old Lead finished its turn.
    note('third', 'next')
    expect(await close()).toBe(true)
    expect(mocks.tookOver).toEqual(['next', 'third'])

    // Its handoffs may lead back to the old Lead, and a team that came back is its own again: it stays.
    mocks.send.mockClear()
    note('old', 'third')
    expect(await close()).toBe(false)
    reassign('next', 'old', 3)
    expect(await close()).toBe(false)
    expect(mocks.send).not.toHaveBeenCalled()
    db.close()
  })
})
