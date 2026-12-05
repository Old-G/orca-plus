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
})
