import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

  describe('what the owner has read (T23b)', () => {
    const A = ['structured-agent-session-claude_a']
    const B = ['structured-agent-session-claude_b']
    beforeEach(() => void vi.useFakeTimers({ now: 100_000 }))
    afterEach(() => void vi.useRealTimers())
    const at = (ms: number): void => void vi.setSystemTime(ms)

    it('a chat that only flashed on screen is not seen', () => {
      const chats = createHqShownChats()
      chats.focus('window:1', true)
      chats.report('window:1', A)
      at(100_150)
      chats.report('window:1', B)
      expect(chats.seenAt('claude_a')).toBe(0)
      // Back in the window after a while, he goes straight to another chat.
      chats.focus('window:1', false)
      at(200_000)
      chats.focus('window:1', true)
      at(200_200)
      chats.report('window:1', A)
      expect(chats.seenAt('claude_b')).toBe(0)
      // Two short looks do not add up to a long one, whether he left the chat or the window reloaded.
      at(202_000)
      chats.forget('window:1')
      chats.report('window:1', A)
      at(204_000)
      chats.report('window:1', [])
      expect(chats.seenAt('claude_a')).toBe(0)
    })

    it('a chat shown for three seconds after its reply ended is seen', () => {
      const chats = createHqShownChats()
      const onLeft: number[] = []
      chats.onLeft((sessionId) => onLeft.push(chats.seenAt(sessionId)))
      chats.focus('window:1', true)
      chats.report('window:1', A)
      at(150_000)
      chats.report('window:1', A)
      at(160_000)
      // The listener that closes the chat already knows: replies ended by 157 s are read, later ones not.
      chats.report('window:1', B)
      expect(onLeft).toEqual([157_000])
      at(163_000)
      chats.focus('window:1', false)
      expect(chats.seenAt('claude_b')).toBe(160_000)
    })

    it('a window out of focus shows its chats to nobody', () => {
      const chats = createHqShownChats()
      chats.focus('window:1', false)
      chats.report('window:1', A)
      at(200_000)
      chats.report('window:1', B)
      expect(chats.has('claude_b')).toBe(true)
      expect(chats.seenAt('claude_a')).toBe(0)
    })

    it('a browser tab is read only while it is in focus, across its repeated reports', () => {
      const chats = createHqShownChats()
      const web = (tabs: string[], focused: boolean): void => {
        chats.focus('web:1', focused)
        chats.report('web:1', tabs, Date.now() + 180_000)
      }
      web(A, true)
      // Hidden after a second; shown again for a moment, long after the reply came.
      at(101_000)
      web(A, false)
      at(150_000)
      web(A, true)
      at(151_000)
      web(B, true)
      expect(chats.seenAt('claude_a')).toBe(0)
      // Read across a repeat, then the tab is closed: it says it is hidden and nothing more.
      at(211_000)
      web(B, true)
      at(212_000)
      web(B, false)
      expect(chats.seenAt('claude_b')).toBe(209_000)
      expect(chats.has('claude_b')).toBe(true)
    })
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

  it('keeps when a chat was read across a restart of the app', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 25, 10, 0) })
    const dir = mkdtempSync(join(tmpdir(), 'hq-seen-'))
    const file = join(dir, 'seen.json')
    try {
      const before = createHqShownChats()
      before.keep(file)
      before.report('window:1', ['structured-agent-session-claude_a'])
      vi.advanceTimersByTime(10_000)
      before.report('window:1', [])
      const after = createHqShownChats()
      after.keep(file)
      expect(before.seenAt('claude_a')).toBe(Date.now() - 3_000)
      expect(after.seenAt('claude_a')).toBe(Date.now() - 3_000)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      vi.useRealTimers()
    }
  })
})
