import { describe, expect, it } from 'vitest'
import { createHqShownChats } from './hq-shown-chats'

describe('chats a window shows (chat-kept-while-shown)', () => {
  it('keeps each window’s report, drops it on an empty report or when the window goes', () => {
    const chats = createHqShownChats()
    chats.report('window:1', ['structured-agent-session-claude_a'])
    chats.report('window:2', ['structured-agent-session-claude_b:tab-1', 'terminal-7', 42])
    expect([...chats.shown()].sort()).toEqual(['claude_a', 'claude_b'])
    chats.report('window:1', [])
    expect([...chats.shown()]).toEqual(['claude_b'])
    expect(chats.has('claude_a')).toBe(false)
    expect(chats.has('claude_b')).toBe(true)
    chats.forget('window:2')
    expect(chats.shown().size).toBe(0)
  })

  it('tells which chat went out of every sight, and whether a window has spoken at all', () => {
    const chats = createHqShownChats()
    const left: string[] = []
    chats.onLeft((sessionId) => left.push(sessionId))
    expect(chats.reported()).toBe(false)
    chats.report('window:1', ['structured-agent-session-claude_a'])
    chats.report('window:2', ['structured-agent-session-claude_a'])
    chats.report('window:1', [])
    expect(left).toEqual([])
    // HQ covers the panes: the window shows no chat, and says so.
    chats.report('window:2', [])
    expect(left).toEqual(['claude_a'])
    expect(chats.reported()).toBe(true)
    chats.forget('window:1')
    chats.forget('window:2')
    expect(chats.reported()).toBe(false)
  })

  it('ignores a report that is not a list', () => {
    const chats = createHqShownChats()
    chats.report('window:1', 'structured-agent-session-claude_a')
    expect(chats.shown().size).toBe(0)
  })

  it('drops a web client’s report once it is not repeated in time', () => {
    const chats = createHqShownChats()
    chats.report('web:conn-1', ['structured-agent-session-claude_w'], 1_000)
    expect(chats.has('claude_w', 999)).toBe(true)
    expect(chats.has('claude_w', 1_000)).toBe(false)
    expect(chats.shown(2_000).size).toBe(0)
  })

  it('never refuses a desktop window, whatever the web leases (Codex 05.12)', () => {
    const chats = createHqShownChats()
    const soon = Date.now() + 60_000
    for (let i = 0; i < 40; i++) {
      chats.report(`web:${i}`, [`structured-agent-session-claude_w${i}`], soon)
    }
    chats.report('window:1', ['structured-agent-session-claude_d'])
    expect(chats.has('claude_d')).toBe(true)
    expect(chats.has('claude_w39')).toBe(false)
  })
})
