import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from './agent-session/journal/agent-session-journal-types'
import {
  HqBoardOpenRows,
  readHqBoardFullText,
  type HqBoardChatReader,
  type HqBoardFullPart
} from './hq-board-full-text'

const say = (itemId: string, text: string, at: number, agentId?: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader needs only these.
  ({
    itemId,
    observedAt: at,
    ...(agentId ? { agentId } : {}),
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  }) as unknown as AgentJournalRenderItem

/** Pages hold messages shortened, as the chat's history does; only a read by id is whole. */
function chatOf(items: AgentJournalRenderItem[]): HqBoardChatReader {
  return {
    item: async (id) => items.find((item) => item.itemId === id) ?? null,
    page: async () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one page, no older ones.
      ({
        items: items.map((item) => ({
          ...item,
          body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'short' }] }
        })),
        hasOlder: false,
        window: { nextCursor: null }
      }) as unknown as Awaited<ReturnType<HqBoardChatReader['page']>>
  }
}

it('reads the whole summary and the lead’s own newest answer', async () => {
  const chat = chatOf([
    say('summary', 'the whole summary', 1),
    say('newest', 'the whole answer', 2),
    say('child', 'a subagent talks', 3, 'child')
  ])
  expect(await readHqBoardFullText(chat, 'summary')).toEqual([
    { kind: 'summary', at: 1, text: 'the whole summary' },
    { kind: 'new', at: 2, text: 'the whole answer' }
  ])
})

it('fails when the chat has no answer to read', async () => {
  await expect(readHqBoardFullText(chatOf([]), null)).rejects.toThrow('no answer in the chat')
})

it('an open row keeps its text when a later read fails', async () => {
  const settle = () => new Promise((done) => setTimeout(done, 0))
  const parts: HqBoardFullPart[] = [{ kind: 'last', at: 1, text: 'read once' }]
  const rows = new HqBoardOpenRows()
  rows.open('lead', { version: '1', read: async () => parts })
  await settle()
  rows.follow('lead', { version: '2', read: () => Promise.reject(new Error('offline')) })
  await settle()
  expect(rows.get('lead')).toEqual({ parts, failed: true })
})
