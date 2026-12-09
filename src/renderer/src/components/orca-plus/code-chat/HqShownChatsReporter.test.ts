import { describe, expect, it } from 'vitest'
import { shownChatTabs } from './HqShownChatsReporter'

const chat = (id: string): string => `structured-agent-session-${id}`

describe('chats a window shows (chat-kept-while-shown)', () => {
  it('lists every pane’s active chat tab and the sidebar chat, sorted, without terminals', () => {
    expect(
      shownChatTabs({
        workbenchVisible: true,
        paneTabs: [chat('b'), 'terminal-1', null, chat('a')],
        sidebarVisible: true,
        sidebarTab: chat('c')
      })
    ).toEqual([chat('a'), chat('b'), chat('c')])
  })

  it('drops the panes when HQ or Settings covers the workbench, and a closed sidebar', () => {
    expect(
      shownChatTabs({
        workbenchVisible: false,
        paneTabs: [chat('a')],
        sidebarVisible: true,
        sidebarTab: chat('c')
      })
    ).toEqual([chat('c')])
    expect(
      shownChatTabs({
        workbenchVisible: true,
        paneTabs: [chat('a')],
        sidebarVisible: false,
        sidebarTab: chat('c')
      })
    ).toEqual([chat('a')])
  })

  it('counts the chat HQ’s messenger shows while HQ covers the workbench (owner 10.12)', () => {
    expect(
      shownChatTabs({
        workbenchVisible: false,
        paneTabs: [chat('a')],
        sidebarVisible: false,
        sidebarTab: null,
        hqTabs: [chat('hq')]
      })
    ).toEqual([chat('hq')])
    expect(
      shownChatTabs({
        workbenchVisible: false,
        paneTabs: [],
        sidebarVisible: false,
        sidebarTab: null,
        hqTabs: ['terminal-1']
      })
    ).toEqual([])
  })
})
