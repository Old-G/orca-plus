import { expect, it, vi } from 'vitest'
import type { HqChatItem } from '../hq/hq-chat-list'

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
    page: {
      items: [
        say('The refund is live.'),
        say('Still reading the files.', { agentId: 'child', parentAgentId: 'root' })
      ]
    }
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
  const texts = new ChatTexts()
  await texts.refresh([chat])
  expect(texts.reply('session-1')).toBe('The refund is live.')
})
