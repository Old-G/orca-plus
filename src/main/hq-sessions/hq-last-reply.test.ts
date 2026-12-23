import { beforeEach, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({
  items: [] as unknown[] | null,
  hasOlder: false,
  deep: null as unknown[] | null
}))
// Why: the reader pages back while `filled` says the turn start is not in; the mock's second page is `deep`.
vi.mock('../runtime/orchestration/workers/archives/structured-worker-journal-page', () => ({
  readStructuredLineageJournalPage: async (
    _lineage: string[],
    filled: (items: readonly unknown[]) => boolean
  ) => {
    if (!page.items) {
      return null
    }
    if (page.hasOlder && page.deep && !filled(page.items)) {
      return { items: [...page.deep, ...page.items], sessionIds: [], hasOlder: false }
    }
    return { items: page.items, sessionIds: [], hasOlder: page.hasOlder }
  }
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
    page.hasOlder = false
    page.deep = null
  })

  it('returns the whole last assistant text, long lines kept', async () => {
    const long = `${'x'.repeat(5000)}\nЧат можно закрывать`
    page.items = [say(3, 'assistant', long), say(1, 'user', 'go')]
    expect(await readHqLastReply('s', true)).toBeNull()
    expect(await readHqLastReply('s')).toEqual({ text: long, at: 3000 })
  })

  it('is null when a prompt came after the reply; an unreadable journal throws, not «no reply»', async () => {
    page.items = [say(1, 'assistant', 'Чат можно закрывать'), say(2, 'user', 'ещё вопрос')]
    expect(await readHqLastReply('s')).toBeNull()
    page.items = null
    await expect(readHqLastReply('s')).rejects.toThrow()
  })

  it("throws when even the deeper tail ends before the turn's prompt, so an earlier part cannot be checked", async () => {
    page.items = [say(5, 'assistant', 'Чат можно закрывать')]
    page.hasOlder = true
    await expect(readHqLastReply('s')).rejects.toThrow(/longer than the journal read/)
  })

  it('reads deeper when a long turn fills the first tail before its prompt (07.12)', async () => {
    page.items = [say(5, 'assistant', 'Готово.')]
    page.hasOlder = true
    page.deep = [say(1, 'user', 'go')]
    expect(await readHqLastReply('s')).toEqual({ text: 'Готово.', at: 5000 })
  })

  it('a background turn replaces a previous wait even without a new user message', async () => {
    page.items = [
      say(1, 'user', 'go'),
      say(2, 'assistant', 'Не закрывай: жду CI'),
      { sequence: 3, body: { kind: 'turn', state: 'completed', outcome: 'success', turnId: 'ci' } },
      say(4, 'assistant', 'Готово.'),
      say(5, 'assistant', 'Чат можно закрывать')
    ]
    expect(await readHqLastReply('s')).toEqual({ text: 'Готово.\nЧат можно закрывать', at: 5000 })
    expect(await readHqLastReply('s', true)).toEqual({
      text: 'Готово.\nЧат можно закрывать',
      at: 5000
    })
    page.items.push({ sequence: 6, body: { kind: 'turn', state: 'interrupted', turnId: 'next' } })
    expect(await readHqLastReply('s', true)).toBeNull()
    await expect(readHqLastReply('s')).rejects.toThrow(/no confirmed reply/)
  })

  it('a reply ends with its turn, not with its first words (T23)', async () => {
    const turn = { kind: 'turn', state: 'completed', outcome: 'success', turnId: 't' }
    page.items = [
      say(1, 'user', 'go'),
      { sequence: 2, body: { ...turn, completedAt: 90_000 } },
      say(3, 'assistant', 'Чат можно закрывать')
    ]
    expect((await readHqLastReply('s'))?.at).toBe(90_000)
  })

  it('a reply with a message inside its turn ends with the turn', async () => {
    const turn = { kind: 'turn', state: 'completed', outcome: 'success', turnId: 't' }
    page.items = [
      { sequence: 1, body: { ...turn, completedAt: 90_000 } },
      say(2, 'assistant', 'Смотрю'),
      say(3, 'user', 'и ещё вот это'),
      say(20, 'assistant', 'Чат можно закрывать')
    ]
    const reply = { text: 'Чат можно закрывать', at: 90_000 }
    expect(await readHqLastReply('s')).toEqual(reply)
    // The turn row lies a page above the message sent into it.
    page.deep = page.items.slice(0, 2)
    page.items = page.items.slice(2)
    page.hasOlder = true
    expect(await readHqLastReply('s')).toEqual(reply)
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
