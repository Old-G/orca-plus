import { expect, it, vi } from 'vitest'
import type { HqChatItem } from '../hq/hq-chat-list'

const journal = vi.hoisted(() => ({ items: new Array<object>() }))
const say = (text: string, producer: object = {}) => ({
  ...producer,
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
})

vi.mock('@/components/native-chat/session/status/use-lead-summary', () => ({
  chatSessionRuntime: () => null,
  leadSummaryOf: () => undefined
}))
vi.mock('@/runtime/native-chat/journal/structured-agent-session-journal-reads', () => ({}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: async () => ({
    page: { items: journal.items }
  })
}))

import { ChatTexts } from './hq-plus-board-chat-texts'

it("the phone board shows the chat's own words, not its subagent's", async () => {
  const chat: HqChatItem = Object.assign(Object.create(null), {
    kind: 'chat',
    group: 'working',
    sortAt: 1,
    tab: { contentType: 'agent-session', entityId: 'session-1' }
  })
  const subagent = say('Still reading the files.', { agentId: 'child', parentAgentId: 'root' })
  journal.items = [say('The refund is live.'), subagent]
  const texts = new ChatTexts()
  await texts.refresh([chat])
  expect(texts.reply('session-1')).toBe('The refund is live.')
  // The subagent has pushed the chat's own words out of the tail.
  journal.items = [subagent]
  await texts.refresh([{ ...chat, group: 'done', sortAt: 2 }])
  expect(texts.reply('session-1')).toBe('The refund is live.')
})
