import { describe, expect, it } from 'vitest'
import { createHqShownChats } from './hq-shown-chats'

describe('chats a window shows (chat-kept-while-shown)', () => {
  it('keeps each window’s report, drops it on an empty report or when the window goes', () => {
    const chats = createHqShownChats()
    chats.report(1, ['structured-agent-session-claude_a'])
    chats.report(2, ['structured-agent-session-claude_b:tab-1', 'terminal-7', 42])
    expect([...chats.shown()].sort()).toEqual(['claude_a', 'claude_b'])
    chats.report(1, [])
    expect([...chats.shown()]).toEqual(['claude_b'])
    expect(chats.has('claude_a')).toBe(false)
    expect(chats.has('claude_b')).toBe(true)
    chats.forget(2)
    expect(chats.shown().size).toBe(0)
  })

  it('ignores a report that is not a list', () => {
    const chats = createHqShownChats()
    chats.report(1, 'structured-agent-session-claude_a')
    expect(chats.shown().size).toBe(0)
  })
})
