import { beforeEach, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({ items: [] as unknown[] | null }))
vi.mock('../runtime/orchestration/workers/archives/structured-worker-journal-page', () => ({
  readStructuredJournalPage: async () =>
    page.items ? { items: page.items, hasOlder: false } : null
}))

import { readHqLastReply } from './hq-last-reply'

const say = (sequence: number, role: string, text: string, observedAt = sequence * 1000) => ({
  itemId: `i${sequence}`,
  revision: 1,
  sequence,
  observedAt,
  body: { kind: 'message', role, blocks: [{ type: 'text', text }] }
})

describe('readHqLastReply (T1)', () => {
  beforeEach(() => {
    page.items = null
  })

  it('returns the whole last assistant text, long lines kept', async () => {
    const long = `${'x'.repeat(5000)}\nЧат можно закрывать`
    page.items = [say(3, 'assistant', long), say(1, 'user', 'go')]
    expect(await readHqLastReply('s')).toEqual({ text: long, at: 3000 })
  })

  it('is null when a prompt came after the reply; an unreadable journal throws, not «no reply»', async () => {
    page.items = [say(1, 'assistant', 'Чат можно закрывать'), say(2, 'user', 'ещё вопрос')]
    expect(await readHqLastReply('s')).toBeNull()
    page.items = null
    await expect(readHqLastReply('s')).rejects.toThrow()
  })

  it('joins the parts of one reply, so a keep-open line in an earlier part is seen', async () => {
    page.items = [
      say(1, 'user', 'go'),
      say(2, 'assistant', 'Не закрывай: жду Ann'),
      say(3, 'assistant', 'Чат можно закрывать')
    ]
    expect(await readHqLastReply('s')).toEqual({
      text: 'Не закрывай: жду Ann\nЧат можно закрывать',
      at: 3000
    })
  })
})
