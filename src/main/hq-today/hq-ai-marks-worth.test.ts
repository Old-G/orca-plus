import { describe, expect, it, vi } from 'vitest'
import type { PulseWaiting } from '../../shared/pulse-types'
import type { SlackOwnerResult } from '../slack/slack-owner-actions'
import { createHqAiMarks, installHqAiMarks, type HqAiMarksStore } from './hq-ai-marks'
import { hqMarkAnswerDelivered } from './hq-ai-marks-deps'
import { hqAiPickWorth, hqAiWorthPrompt, parseHqAiWorth } from './hq-ai-marks-worth'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function answerDraft(ts: string, text: string, threadTs: string | null = null): HqIntakeDraft {
  return {
    channel: 'DAAAA0002',
    ts,
    threadTs,
    author: 'Ann',
    authorSlackId: null,
    venue: 'dm',
    text,
    links: [],
    files: [],
    permalink: null,
    at: 0
  }
}

function memoryStore() {
  const taken: string[] = []
  const released: string[] = []
  const finished: string[] = []
  const store: HqAiMarksStore = {
    aiTaken: (input) => {
      taken.push(input.ts)
      return true
    },
    aiReleased: (input) => {
      released.push(input.ts)
    },
    aiMarkOf: () => null,
    aiMarksToFinish: () => [],
    aiFinished: (input) => {
      finished.push(input.ts)
    },
    sentMessage: () => null,
    liveChat: (id) => id
  }
  return { store, taken, released, finished }
}

function setup(texts: Record<string, string>, answer: string | null | Error) {
  const { store, taken, released, finished } = memoryStore()
  const reads: { ts: string; threadTs: string | null }[] = []
  const ask = vi.fn(async (_prompt: string) => {
    if (answer instanceof Error) {
      throw answer
    }
    return answer
  })
  const react = vi.fn(async (): Promise<SlackOwnerResult> => 'done')
  const card = vi.fn()
  const marks = createHqAiMarks({
    store: () => store,
    takenName: () => 'robot_face',
    react,
    ack: async () => 'done',
    now: () => 1_000,
    warn: () => {},
    card,
    worth: (input) =>
      hqAiPickWorth(
        {
          readText: async (message, threadTs) => {
            reads.push({ ts: message.ts, threadTs })
            return texts[message.ts] ?? null
          },
          ask
        },
        input
      )
  })
  return { marks, taken, released, finished, reads, ask, react, card }
}

const at = (ts: string) => ({ channel: 'DAAAA0002', ts })

describe('hq-ai-marks-worth: the 🤖 and the card only on a message that gives the chat work', () => {
  it('«Привет» / «Я чутка выпал» / «Сегодня всё сделаем» — no 🤖, no card, no record; the chat still gets the answer', async () => {
    const texts = {
      '1700000001.000100': 'Привет',
      '1700000002.000100': 'Я чутка выпал, извините',
      '1700000003.000100': 'Сегодня всё сделаем'
    }
    const { marks, taken, released, finished, ask, react, card } = setup(texts, '{"work": null}')
    installHqAiMarks(marks)
    const waiting: PulseWaiting = {
      id: 'w1',
      direction: 'on-them',
      personId: null,
      project: null,
      detail: null,
      source: 'slack',
      status: 'open',
      dueAt: null,
      resolution: null,
      createdAt: 0,
      resolvedAt: null,
      paneKey: null,
      worktreeId: null,
      replyAuthor: null,
      repliedAt: null,
      replyDeliveredAt: 1,
      title: 'Пришли выгрузку заказов',
      reply: 'Привет\nЯ чутка выпал, извините\nСегодня всё сделаем',
      replyTs: '1700000001.000100',
      replyParts: ['1700000002.000100', '1700000003.000100'],
      replyLink: 'https://x.slack.com/archives/DAAAA0002/p1700000001000100',
      sourceRef: null,
      replySkipped: false,
      replyDeliveredTo: null,
      agentSessionId: 'chat-1'
    }
    const runtime = { pulseMarkWaitingReplyDelivered: vi.fn(() => waiting) }
    expect(hqMarkAnswerDelivered(runtime, 'w1', '1700000001.000100')).toBe(waiting)
    await flush()
    installHqAiMarks(null)
    expect(runtime.pulseMarkWaitingReplyDelivered).toHaveBeenCalledOnce()
    expect(ask).toHaveBeenCalledOnce()
    expect(ask.mock.calls[0]?.[0]).toContain('Пришли выгрузку заказов')
    expect(ask.mock.calls[0]?.[0]).toContain('3. """Сегодня всё сделаем"""')
    expect(react).not.toHaveBeenCalled()
    expect(card).not.toHaveBeenCalled()
    // Recorded at once (a 👾 meanwhile sees the chat has them), then closed without a ✅ — kept, so a
    // later 👾 still sees the chat has them and the router does not send them again (Codex r4).
    expect(taken).toHaveLength(3)
    expect(finished).toEqual(taken)
    expect(released).toEqual([])
  })

  it('the record is there while the check runs — a 👾 meanwhile sees the chat has it', async () => {
    let answer: (value: string | null) => void = () => {}
    const { react } = setup({ '6.1': 'вот данные' }, null)
    const { store, taken } = memoryStore()
    const worthMarks = createHqAiMarks({
      store: () => store,
      takenName: () => 'robot_face',
      react,
      ack: async () => 'done',
      now: () => 1_000,
      warn: () => {},
      worth: () => new Promise((resolve) => (answer = (v) => resolve(v ? at('6.1') : null)))
    })
    expect(worthMarks.take([at('6.1')], 'chat-1', 'reply')).toEqual([at('6.1')])
    expect(taken).toEqual(['6.1'])
    expect(react).not.toHaveBeenCalled()
    answer('yes')
    await flush()
    expect(react).toHaveBeenCalledOnce()
  })

  it('«вот данные: …» — one 🤖 and a card', async () => {
    const { marks, react, card, taken, released, finished } = setup({}, '{"work": 1}')
    const draft = answerDraft('2.1', 'вот данные: 120 заказов')
    marks.take([at('2.1')], 'chat-1', 'answer', draft, 'Сколько заказов?')
    await flush()
    expect(react).toHaveBeenCalledExactlyOnceWith('DAAAA0002', '2.1', 'robot_face', true)
    expect(taken).toEqual(['2.1'])
    expect(released).toEqual([])
    expect(finished).toEqual([])
    expect(card).toHaveBeenCalledOnce()
    expect(card.mock.calls[0]?.[0]).toMatchObject({ messages: [at('2.1')], draft })
  })

  it('a series «привет» + «вот файл» — the 🤖 only on the second', async () => {
    const texts = { '3.1': 'привет', '3.2': 'вот файл: report.xlsx' }
    const { marks, react, card, ask, released, finished, reads } = setup(texts, '{"work": 2}')
    marks.take([at('3.1'), at('3.2')], 'chat-1', 'answer', answerDraft('3.1', 'x', '3.0'))
    await flush()
    expect(ask.mock.calls[0]?.[0]).toContain('2. """вот файл: report.xlsx"""')
    expect(react).toHaveBeenCalledExactlyOnceWith('DAAAA0002', '3.2', 'robot_face', true)
    expect(card.mock.calls[0]?.[0]).toMatchObject({ messages: [at('3.2')] })
    expect(card.mock.calls[0]?.[0]).not.toHaveProperty('draft')
    // Codex r4: the parts of an answer in a thread are read in that thread, and so is the card's.
    expect(reads).toEqual([
      { ts: '3.1', threadTs: '3.0' },
      { ts: '3.2', threadTs: '3.0' }
    ])
    expect(card.mock.calls[0]?.[0]).toMatchObject({ threadTs: '3.0' })
    expect(finished).toEqual(['3.1'])
    expect(released).toEqual([])
  })

  it('a series whose parts cannot be read — no 🤖: the joined answer is not one part’s words', async () => {
    const { marks, react, card, ask } = setup({}, '{"work": 1}')
    marks.take(
      [at('7.1'), at('7.2')],
      'chat-1',
      'answer',
      answerDraft('7.1', 'спасибо\nвот данные: 120 заказов', '7.0')
    )
    await flush()
    expect(ask).not.toHaveBeenCalled()
    expect(react).not.toHaveBeenCalled()
    expect(card).not.toHaveBeenCalled()
  })

  it('the model failed (null, throws, garbage) — no 🤖', async () => {
    for (const answer of [null, new Error('limit'), 'sure!']) {
      const { marks, react, card, taken, released, finished } = setup(
        { '4.1': 'вот данные' },
        answer
      )
      marks.take([at('4.1')], 'chat-1', 'reply')
      await flush()
      expect(react).not.toHaveBeenCalled()
      expect(card).not.toHaveBeenCalled()
      expect(finished).toEqual(taken)
      expect(released).toEqual([])
    }
  })

  it('the router and the owner are not checked — their 🤖 stays as it was', () => {
    const { marks, react, ask } = setup({}, '{"work": null}')
    expect(marks.take([at('5.1')], 'chat-1', 'owner')).toEqual([at('5.1')])
    expect(marks.take([at('5.2')], 'chat-1', 'router')).toEqual([at('5.2')])
    expect(ask).not.toHaveBeenCalled()
    expect(react).toHaveBeenCalledTimes(2)
  })

  it('parses the pick and keeps the question out of a reply prompt', () => {
    expect(parseHqAiWorth('{"work": 2}', 3)).toBe(1)
    expect(parseHqAiWorth('{"work": 4}', 3)).toBeUndefined()
    expect(parseHqAiWorth('{"work": null}', 3)).toBeNull()
    expect(parseHqAiWorth('no', 3)).toBeUndefined()
    expect(hqAiWorthPrompt(null, ['a'])).not.toContain('had asked')
  })
})
