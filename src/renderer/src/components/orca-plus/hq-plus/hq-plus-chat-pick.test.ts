import { expect, it, vi } from 'vitest'
import { hqNewChatAsk } from '../hq/hq-chat-ask'
import { hqPlusPickChat, hqPlusTakeFinished } from './hq-plus-chat-pick'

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

it('a Take send that ends after the owner left its panel reloads the feed but does not navigate (Codex 03.12)', () => {
  const left = { reload: vi.fn(), close: vi.fn(), open: vi.fn() }
  hqPlusTakeFinished(() => null, { id: 't1' }, left)
  hqPlusTakeFinished(() => ({ id: 't2' }), { id: 't1' }, left)
  expect(left.reload).toHaveBeenCalledTimes(2)
  expect(left.close).not.toHaveBeenCalled()
  expect(left.open).not.toHaveBeenCalled()
  const stayed = { reload: vi.fn(), close: vi.fn(), open: vi.fn() }
  hqPlusTakeFinished(() => ({ id: 't1' }), { id: 't1' }, stayed)
  expect(stayed.close).toHaveBeenCalledOnce()
  expect(stayed.open).toHaveBeenCalledOnce()
})
