import { expect, it, vi } from 'vitest'
import { hqNewChatAsk } from '../hq/hq-chat-ask'
import { hqPlusPickChat } from './hq-plus-chat-pick'

it('picking a chat clears the Take panel and the Router, and cancels a pending fallback (Codex 02.12)', () => {
  const pending = hqNewChatAsk()
  const panel = {
    setRouterOpen: vi.fn(),
    setPanelCard: vi.fn(),
    setTake: vi.fn(),
    setChatKey: vi.fn(),
    setChatFolded: vi.fn(),
    setTab: vi.fn()
  }
  hqPlusPickChat(panel, 'chat-1')
  expect(panel.setTake).toHaveBeenCalledWith(null)
  expect(panel.setRouterOpen).toHaveBeenCalledWith(false)
  expect(panel.setPanelCard).toHaveBeenCalledWith(false)
  expect(panel.setChatKey).toHaveBeenCalledWith('chat-1')
  expect(panel.setChatFolded).toHaveBeenCalledWith(false)
  expect(panel.setTab).toHaveBeenCalledWith('session')
  expect(pending()).toBe(false)
})

it("a chat opened by HQ itself (a fallback's own navigation) does not cancel that fallback", () => {
  const pending = hqNewChatAsk()
  const noop = (): void => {}
  hqPlusPickChat(
    {
      setRouterOpen: noop,
      setPanelCard: noop,
      setTake: vi.fn(),
      setChatKey: noop,
      setChatFolded: noop,
      setTab: noop
    },
    'lead',
    { ownerPick: false }
  )
  expect(pending()).toBe(true)
})
