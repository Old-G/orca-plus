import { beforeEach, describe, expect, it, vi } from 'vitest'

type StoreView = { activeView: string; settings: { hqChatsView?: boolean } | null }

const mocks = vi.hoisted(() => {
  const state: StoreView = { activeView: 'hq', settings: {} }
  return { state, openHqScreen: vi.fn() }
})

vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('./hq-view', () => ({ openHqScreen: mocks.openHqScreen }))

import { hqChatKey } from './hq-chat-list'
import { hqNewChatAsk } from './hq-chat-ask'
import {
  openChatInShownHq,
  openHqChat,
  rememberHqChat,
  rememberedHqChat,
  rememberedHqChatByAsk,
  setShownHqChatTab,
  shownHqChatTabId,
  subscribeShownHqChat
} from './hq-chat-open'

beforeEach(() => {
  vi.clearAllMocks()
  rememberHqChat(null)
  mocks.state = { activeView: 'hq', settings: {} }
})

describe('openChatInShownHq', () => {
  it('opens the chat in HQ while its messenger is in front', () => {
    expect(openChatInShownHq('wt-1', 'tab-1')).toBe(true)
    expect(rememberedHqChat()).toBe(hqChatKey('wt-1', 'tab-1'))
    expect(mocks.openHqScreen).toHaveBeenCalledWith('chats')
  })

  it('leaves the chat to its project in the Code mode, the old HQ view, or without a tab', () => {
    mocks.state = { activeView: 'terminal', settings: {} }
    expect(openChatInShownHq('wt-1', 'tab-1')).toBe(false)
    mocks.state = { activeView: 'hq', settings: { hqChatsView: false } }
    expect(openChatInShownHq('wt-1', 'tab-1')).toBe(false)
    mocks.state = { activeView: 'hq', settings: {} }
    expect(openChatInShownHq('wt-1', undefined)).toBe(false)
    expect(mocks.openHqScreen).not.toHaveBeenCalled()
    expect(rememberedHqChat()).toBeNull()
  })
})

describe('who asked HQ to open a chat (Codex 02.12)', () => {
  it("marks a fallback's own open, and only that one", () => {
    openHqChat('k1', { byAsk: true })
    expect(rememberedHqChatByAsk()).toBe(true)
    openHqChat('k2')
    expect(rememberedHqChatByAsk()).toBe(false)
  })

  it("an owner's open (palette, toast) cancels a fallback on its way even before HQ+ is mounted", () => {
    const pending = hqNewChatAsk()
    openHqChat('k3', { byAsk: true })
    expect(pending()).toBe(true)
    openHqChat('k4')
    expect(pending()).toBe(false)
  })
})

describe('the chat HQ shows (chat-kept-while-shown, owner 10.12)', () => {
  it('tells subscribers when the shown chat changes, not when it is set again', () => {
    const heard = vi.fn()
    const off = subscribeShownHqChat(heard)
    setShownHqChatTab({ worktreeId: 'w', tabId: 'structured-agent-session-a' })
    setShownHqChatTab({ worktreeId: 'w', tabId: 'structured-agent-session-a' })
    expect(shownHqChatTabId()).toBe('structured-agent-session-a')
    setShownHqChatTab(null)
    expect(shownHqChatTabId()).toBeNull()
    off()
    setShownHqChatTab({ worktreeId: 'w', tabId: 'structured-agent-session-b' })
    expect(heard).toHaveBeenCalledTimes(2)
    setShownHqChatTab(null)
  })
})
