import { describe, expect, it, vi } from 'vitest'
import { hqChatsInView, markHqChatInView, subscribeHqChatsInView } from './hq-chat-in-view'

describe('chats HQ has in view (chat-kept-while-shown, owner 10.12)', () => {
  it('holds a chat while any view of it is mounted and drops it with the last one', () => {
    const heard = vi.fn()
    const off = subscribeHqChatsInView(heard)
    const releaseB = markHqChatInView('tab-b')
    const releaseA = markHqChatInView('tab-a')
    const releaseA2 = markHqChatInView('tab-a')
    expect(hqChatsInView()).toBe('tab-a\ntab-b')
    releaseA()
    releaseA()
    expect(hqChatsInView()).toBe('tab-a\ntab-b')
    releaseA2()
    releaseB()
    expect(hqChatsInView()).toBe('')
    off()
    expect(heard).toHaveBeenCalledTimes(4)
  })
})
