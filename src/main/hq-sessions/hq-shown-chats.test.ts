import { describe, expect, it, vi } from 'vitest'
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

  it('knows when the owner last had a chat in front of him (T23)', () => {
    vi.useFakeTimers({ now: 1_000 })
    try {
      const chats = createHqShownChats()
      const tab = ['structured-agent-session-claude_a']
      const onLeft: number[] = []
      chats.onLeft((sessionId) => onLeft.push(chats.seenAt(sessionId)))
      chats.report('window:1', tab)
      vi.setSystemTime(5_000)
      // He leaves the chat: seen until now, and the listener that closes it already knows.
      chats.report('window:1', [])
      expect(onLeft).toEqual([5_000])
      // A window out of focus, or one that reloads, shows it to nobody.
      vi.setSystemTime(9_000)
      chats.report('window:1', tab, undefined, null)
      chats.report('window:1', [], undefined, null)
      chats.report('window:1', tab, undefined, null)
      // He comes back to the window and goes straight to another chat: this one is not read.
      chats.report('window:1', ['structured-agent-session-claude_c'], undefined, 200)
      expect(chats.seenAt('claude_c')).toBe(9_000)
      chats.forget('window:1')
      expect(chats.seenAt('claude_a')).toBe(5_000)
      expect(chats.seenAt('claude_b')).toBe(0)
      // Read, then off to another app: seen until he left.
      chats.report('window:2', tab, undefined, null)
      vi.setSystemTime(12_000)
      chats.blurred('window:2', 1_000)
      expect(chats.seenAt('claude_a')).toBe(5_000)
      chats.blurred('window:2', 10_000)
      expect(chats.seenAt('claude_a')).toBe(12_000)
    } finally {
      vi.useRealTimers()
    }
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
