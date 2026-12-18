import { describe, expect, it } from 'vitest'
import { hqIntakeKey, type HqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { pollHqSlackIntake } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const NOW = Date.UTC(2026, 9, 21, 18)

function draft(ts: string, overrides: Partial<HqIntakeDraft> = {}): HqIntakeDraft {
  return {
    channel: 'D0AAAAAAAAA',
    ts,
    threadTs: null,
    author: 'Анна',
    authorSlackId: 'U1',
    venue: 'dm',
    text: 'Вот реализация роутов по чату',
    links: [],
    files: [],
    permalink: null,
    at: Math.round(Number(ts) * 1000),
    ...overrides
  }
}

describe('pollHqSlackIntake — DM bursts (router DM burst)', () => {
  const T0 = 1792600100
  const dm = (offset: number, text: string, overrides: Partial<HqIntakeDraft> = {}) =>
    draft(`${T0 + offset}.000100`, {
      channel: 'D0ANN',
      authorSlackId: 'UK',
      author: 'Ann',
      via: 'mention',
      directRequest: true,
      text,
      ...overrides
    })

  async function cardsOf(mentioned: HqIntakeDraft[], raised = new Map<string, string | null>()) {
    const synced: PulseBellInput[][] = []
    await pollHqSlackIntake(
      {
        read: async (run) =>
          run({
            marked: async () => ({ drafts: [], complete: true }),
            mentioned: async () => mentioned
          }),
        raised: () => raised,
        guess: async () => ({ repoId: null, project: null, summary: '' }),
        sync: (_kind, items) => void synced.push([...items]),
        now: () => NOW
      },
      { background: true }
    )
    return (synced[0] ?? []).map((item) => JSON.parse(item.refId ?? '{}') as HqIntake)
  }

  it('one card for a burst, anchored on the first message, nothing lost', async () => {
    const cards = await cardsOf([
      dm(0, 'мне тут нужно понимание ревьювер принял или нет', {
        links: ['https://app.clickup.com/t/1']
      }),
      dm(30, 'вот к примеру таска'),
      dm(100, 'а по дашборду ты ж мне показывал орку')
    ])
    expect(cards).toHaveLength(1)
    expect(cards[0].ts).toBe(`${T0}.000100`)
    expect(cards[0].text.split('\n')).toHaveLength(3)
    expect(cards[0].more).toEqual([`${T0 + 30}.000100`, `${T0 + 100}.000100`])
    expect(cards[0].links).toEqual(['https://app.clickup.com/t/1'])
  })

  it('a burst of pure noise has no card; noise mixed with text keeps one', async () => {
    expect(await cardsOf([dm(0, 'привет'), dm(10, 'вроде ок'), dm(20, '?')])).toHaveLength(0)
    const mixed = await cardsOf([dm(0, 'привет'), dm(10, 'получается сейчас будет теневой режим')])
    expect(mixed).toHaveLength(1)
    expect(mixed[0].text).toContain('привет')
  })

  it('no card when the owner wrote after the burst', async () => {
    const owner = [{ at: (T0 + 60) * 1000, root: null }]
    expect(
      await cardsOf([
        dm(0, 'посмотри задачу', { ownerReplies: owner }),
        dm(30, 'вот ссылка', { ownerReplies: owner })
      ])
    ).toHaveLength(0)
  })

  it('two threads of one DM are two cards; a reply in one thread leaves the other (Codex 18.12)', async () => {
    const owner = [{ at: (T0 + 90) * 1000, root: `${T0 - 500}.000100` }]
    const cards = await cardsOf([
      dm(0, 'по первому треду: проверь сборку', {
        threadTs: `${T0 - 500}.000100`,
        ownerReplies: owner
      }),
      dm(30, 'по второму треду: обнови доступы', {
        threadTs: `${T0 - 400}.000100`,
        ownerReplies: owner
      })
    ])
    expect(cards.map((card) => card.ts)).toEqual([`${T0 + 30}.000100`])
    expect(cards[0].more).toBeUndefined()
  })

  it('two bursts more than the gap apart are two cards', async () => {
    const cards = await cardsOf([
      dm(0, 'первый вопрос'),
      dm(20, 'и ещё'),
      dm(20 + 200, 'второй вопрос')
    ])
    expect(cards.map((card) => card.ts)).toEqual([`${T0}.000100`, `${T0 + 220}.000100`])
  })

  it('a mark on a message of a saved burst splits it out and is routed on its own (Codex 18.12)', async () => {
    const head: HqIntake = {
      ...dm(0, 'первый вопрос\nвторой вопрос'),
      repoId: null,
      project: null,
      summary: '',
      more: [`${T0 + 30}.000100`],
      lastAt: (T0 + 30) * 1000
    }
    const raised = new Map<string, string | null>([[hqIntakeKey(head), JSON.stringify(head)]])
    const marked = { ...dm(30, 'второй вопрос'), via: undefined, newMark: true }
    const outcomes: string[] = []
    const synced: PulseBellInput[][] = []
    await pollHqSlackIntake(
      {
        read: async (run) =>
          run({
            marked: async () => ({ drafts: [marked], complete: true }),
            mentioned: async () => []
          }),
        raised: () => raised,
        guess: async () => ({ repoId: null, project: null, summary: '' }),
        sync: (_kind, items) => void synced.push([...items]),
        noteMark: (_key, outcome) => void outcomes.push(outcome),
        now: () => NOW
      },
      { background: true }
    )
    expect(outcomes).not.toContain('joined a card')
    const cards = (synced[0] ?? []).map((item) => JSON.parse(item.refId ?? '{}') as HqIntake)
    const card = cards.find((entry) => entry.ts === head.ts)
    expect(card?.more).toBeUndefined()
    expect(card?.text).toBe('первый вопрос')
    expect(cards.some((entry) => entry.ts === marked.ts)).toBe(true)
  })

  it('channel messages are not folded', async () => {
    const channel = (offset: number) =>
      dm(offset, `<@UOWNER> вопрос ${offset}`, { channel: 'C0CHAN', venue: 'channel' })
    expect(await cardsOf([channel(0), channel(10)])).toHaveLength(2)
  })
})
