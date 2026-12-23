// Custom build (handoff-on-screen, T24): a handoff moves the screen only when the old chat is on it and
// the owner is not typing there.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  focus: vi.fn(async () => ({ ok: true, where: 'workspace', tabId: 'x', reopened: false })),
  bringBack: vi.fn(async (): Promise<unknown> => null)
}))

vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/lib/workspace/creation/worktree-creation-surface', () => ({
  selectWorktreeCreationSurfaceShown: () => false
}))
vi.mock('./agent-chat-focus-live', () => ({
  focusAgentChat: mocks.focus,
  bringBackAgentChat: mocks.bringBack
}))
vi.mock('./hq-view', () => ({ openHqScreen: vi.fn() }))

import { writeNativeChatDraftCache } from '@/components/native-chat/drafts/native-chat-draft-views'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { chosenCodeChat, setRenderedCodeChatTab } from '../code-chat/code-chat-panel-state'
import { showChatInPlaceOf } from './hq-chat-in-place'
import { markHqChatInView } from './hq-chat-in-view'
import { hqChatKey } from './hq-chat-list'
import { rememberedHqChat, rememberHqChat } from './hq-chat-open'

const WT = 'wt-acme'
const tabOf = (sessionId: string): string => `structured-agent-session-${sessionId}`
const chatTab = (sessionId: string, groupId = 'g1') => ({
  id: tabOf(sessionId),
  contentType: 'agent-session',
  entityId: sessionId,
  groupId
})
const OLD = tabOf('old')
const NEW = tabOf('new')
const target = { worktreeId: WT, sessionId: 'new', inPlaceOf: 'old' }
const calls: string[] = []
const note =
  (name: string) =>
  (...args: unknown[]): void => {
    calls.push([name, ...args.filter((arg) => typeof arg === 'string')].join(' '))
  }

function pane(overrides: Record<string, unknown> = {}): void {
  mocks.state = {
    settings: {},
    activeView: 'terminal',
    activeWorktreeId: WT,
    rightSidebarOpen: false,
    unifiedTabsByWorktree: { [WT]: [chatTab('old'), chatTab('new')] },
    groupsByWorktree: { [WT]: [{ id: 'g1', activeTabId: OLD }] },
    activeGroupIdByWorktree: { [WT]: 'g1' },
    activateTab: note('activate'),
    focusGroup: note('group'),
    setActiveTabType: note('type'),
    ...overrides
  }
}

beforeEach(() => {
  vi.stubGlobal('document', { activeElement: null })
  calls.length = 0
  mocks.focus.mockClear()
  mocks.bringBack.mockReset().mockResolvedValue(null)
  rememberHqChat(null)
  setRenderedCodeChatTab(null)
  writeNativeChatDraftCache(structuredAgentSessionDraftScopeKey('old'), '')
})

describe('a handoff and the screen', () => {
  it('a handoff of the chat on screen shows its successor in its place', async () => {
    pane()
    expect(await showChatInPlaceOf(target, 'old')).toMatchObject({ ok: true, tabId: NEW })
    expect(calls).toEqual([`group ${WT} g1`, `activate ${NEW}`, `type agent-session ${WT}`])

    pane({ activeView: 'hq' })
    const release = markHqChatInView(OLD)
    expect(await showChatInPlaceOf(target, 'old')).toMatchObject({ ok: true, where: 'hq' })
    expect(rememberedHqChat()).toBe(hqChatKey(WT, NEW))
    release()

    pane({
      rightSidebarOpen: true,
      groupsByWorktree: { [WT]: [{ id: 'g1', activeTabId: 'file' }] }
    })
    setRenderedCodeChatTab(OLD)
    expect(await showChatInPlaceOf(target, 'old')).toMatchObject({ ok: true })
    expect(chosenCodeChat(WT)).toBe(hqChatKey(WT, NEW))
  })

  it('leaves the keyboard where the owner works beside the old chat', async () => {
    const split = {
      groupsByWorktree: {
        [WT]: [
          { id: 'g1', activeTabId: OLD },
          { id: 'g2', activeTabId: 'terminal' }
        ]
      },
      activeGroupIdByWorktree: { [WT]: 'g2' }
    }
    pane(split)
    expect(await showChatInPlaceOf(target, 'old')).toMatchObject({ ok: false })
    expect(await showChatInPlaceOf({ ...target, worktreeId: 'wt-other' }, 'old')).toMatchObject({
      ok: false
    })

    pane({
      rightSidebarOpen: true,
      groupsByWorktree: { [WT]: [{ id: 'g1', activeTabId: 'term' }] }
    })
    setRenderedCodeChatTab(OLD)
    vi.stubGlobal('document', { activeElement: { closest: (css: string) => css === '.xterm' } })
    expect(await showChatInPlaceOf(target, 'old')).toMatchObject({ ok: false })
    expect(calls).toEqual([])
    expect(mocks.focus).not.toHaveBeenCalled()
  })

  it('a handoff of a chat nobody looks at starts behind', async () => {
    const behind = [
      { groupsByWorktree: { [WT]: [{ id: 'g1', activeTabId: 'file' }] } },
      // HQ and Settings cover the pane whose active tab is still the old chat.
      { activeView: 'hq' },
      { activeView: 'settings' }
    ]
    for (const overrides of behind) {
      pane(overrides)
      expect(await showChatInPlaceOf(target, 'old')).toMatchObject({ ok: false })
    }
    expect(calls).toEqual([])
    expect(rememberedHqChat()).toBeNull()
    expect(mocks.focus).not.toHaveBeenCalled()
  })

  it('a handoff does not take the screen while the owner has a draft in the old chat', async () => {
    const draft = structuredAgentSessionDraftScopeKey('old')
    pane()
    writeNativeChatDraftCache(draft, 'one more thing')
    expect(await showChatInPlaceOf(target, 'old')).toMatchObject({ ok: false })

    writeNativeChatDraftCache(draft, '')
    pane({ unifiedTabsByWorktree: { [WT]: [chatTab('old')] } })
    mocks.bringBack.mockImplementation(async () => {
      pane()
      writeNativeChatDraftCache(draft, 'typed while the new chat opened')
      return null
    })
    expect(await showChatInPlaceOf(target, 'old')).toMatchObject({ ok: false })
    expect(calls).toEqual([])
  })
})
