import { expect, it } from 'vitest'
import { hqChatPicked, hqNewChatAsk } from './hq-chat-ask'

it('a chat ask stays current until the owner picks a chat or asks again (Codex 02.12)', () => {
  const first = hqNewChatAsk()
  expect(first()).toBe(true)
  const second = hqNewChatAsk()
  expect(first()).toBe(false)
  expect(second()).toBe(true)
  hqChatPicked()
  expect(second()).toBe(false)
})
