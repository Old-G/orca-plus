import { describe, expect, it, vi } from 'vitest'
import type { PulseWaiting } from '../../shared/pulse-types'
import type { SlackOwnerResult } from '../slack/slack-owner-actions'
import {
  createHqAiMarks,
  hqAiAlreadyLine,
  hqAiAlreadyWith,
  hqThreadRootOfReply,
  hqWaitingAnswerChat,
  hqWaitingAnswerMessages,
  type HqAiMarkRow,
  type HqAiMarksStore
} from './hq-ai-marks'

function memoryStore(): HqAiMarksStore & { rows: HqAiMarkRow[]; toFinish: HqAiMarkRow[] } {
  type Row = HqAiMarkRow & { off?: boolean }
  const rows: Row[] = []
  const live = (channel: string, ts: string, chat?: string | null) =>
    rows.filter(
      (row) => row.channel === channel && row.ts === ts && !row.off && (!chat || row.chat === chat)
    )
  const store = {
    rows,
    toFinish: [] as HqAiMarkRow[],
    aiTaken: (input: {
      channel: string
      ts: string
      chat: string
      via: HqAiMarkRow['via']
      at: number
    }) => {
      if (live(input.channel, input.ts, input.chat).length > 0) {
        return false
      }
      rows.push({ ...input, liveChat: input.chat, doneAt: null })
      return true
    },
    aiReleased: (input: { channel: string; ts: string; at: number }) => {
      for (const row of live(input.channel, input.ts)) {
        row.off = true
      }
    },
    aiMarkOf: (channel: string, ts: string) => live(channel, ts).at(-1) ?? null,
    aiMarksToFinish: () => store.toFinish,
    aiFinished: vi.fn(),
    sentMessage: () => null,
    liveChat: (id: string) => id
  }
  return store
}

function marks(opts: { name?: string | null; ack?: SlackOwnerResult } = {}) {
  const store = memoryStore()
  const react = vi.fn(async () => 'done' as SlackOwnerResult)
  const ack = vi.fn(async () => opts.ack ?? ('done' as SlackOwnerResult))
  const service = createHqAiMarks({
    store: () => store,
    takenName: () => (opts.name === undefined ? 'robot_face' : opts.name),
    react,
    ack,
    now: () => 1_000,
    warn: () => {}
  })
  return { store, react, ack, service }
}

const message = { channel: 'D1', ts: '111.1' }

describe('hq-ai-marks: the 🤖 on every message a chat took', () => {
  it('puts the 🤖 on news only — the same chat taking it again does not react again', () => {
    const { react, service } = marks()
    service.take([message, message], 's1', 'owner')
    service.take([message], 's1', 'reply')
    expect(react).toHaveBeenCalledTimes(1)
    expect(react).toHaveBeenCalledWith('D1', '111.1', 'robot_face', true)
  })

  it('records but does not react while the mark is off; skips a new chat with no id', () => {
    const { store, react, service } = marks({ name: null })
    service.take([message], 's1', 'answer')
    service.take([{ channel: 'D1', ts: '222.2' }], 'new', 'owner')
    expect(react).not.toHaveBeenCalled()
    expect(store.rows.map((row) => row.ts)).toEqual(['111.1'])
  })

  it('a released message is news again', () => {
    const { react, service } = marks()
    service.take([message], 's1', 'owner')
    service.release([message])
    expect(service.already('D1', '111.1')).toBeNull()
    service.take([message], 's1', 'owner')
    expect(react).toHaveBeenCalledTimes(2)
  })

  it('finishes a row on a final Slack answer only, and counts the ✅ it put', async () => {
    const done = marks()
    done.store.toFinish = [
      { ...message, chat: 's1', liveChat: 's1', via: 'owner', at: 1, doneAt: null }
    ]
    expect(await done.service.finish(0)).toBe(1)
    expect(done.store.aiFinished).toHaveBeenCalledWith(
      expect.objectContaining({ chat: 's1', at: 1_000 })
    )
    const scope = marks({ ack: 'missing-scope' })
    scope.store.toFinish = done.store.toFinish
    expect(await scope.service.finish(0)).toBe(0)
    expect(scope.store.aiFinished).toHaveBeenCalledTimes(1)
    const failed = marks({ ack: 'failed' as SlackOwnerResult })
    failed.store.toFinish = done.store.toFinish
    expect(await failed.service.finish(0)).toBe(0)
    expect(failed.store.aiFinished).not.toHaveBeenCalled()
  })

  it('finishes a row whose Slack message is gone, once, without counting a ✅', async () => {
    const gone = marks({ ack: 'gone' as SlackOwnerResult })
    gone.store.toFinish = [
      { ...message, chat: 's1', liveChat: 's1', via: 'owner', at: 1, doneAt: null }
    ]
    expect(await gone.service.finish(0)).toBe(0)
    expect(gone.store.aiFinished).toHaveBeenCalledTimes(1)
  })
})

describe('hq-ai-marks: a 👾 on a message a chat already has', () => {
  it('names the chat by the ai record, else by the router’s own send', () => {
    const row = { ...message, chat: 'a', liveChat: 'b', via: 'owner' as const, at: 1, doneAt: 5 }
    expect(
      hqAiAlreadyWith(
        { aiMarkOf: () => row, sentMessage: () => 'x', liveChat: (id) => id },
        'D1',
        '111.1'
      )
    ).toEqual({ chat: 'b', done: true })
    expect(
      hqAiAlreadyWith(
        { aiMarkOf: () => null, sentMessage: () => 'x', liveChat: (id) => `${id}2` },
        'D1',
        '111.1'
      )
    ).toEqual({ chat: 'x2', done: false })
    expect(
      hqAiAlreadyWith(
        { aiMarkOf: () => null, sentMessage: () => null, liveChat: (id) => id },
        'D1',
        '1.1'
      )
    ).toBeNull()
  })

  it('writes one bell line per message and state, with the chat to open', () => {
    const working = hqAiAlreadyLine(message, { chat: 's1', title: 'acme/billing', done: false })
    expect(working).toMatchObject({
      kind: 'router.outcome',
      title: 'уже в acme/billing, в работе',
      sessionId: 's1',
      refId: 'slack:D1:111.1',
      dedupeKey: 'router-already:D1:111.1:в работе'
    })
    expect(hqAiAlreadyLine(message, { chat: 's1', title: null, done: true }).title).toBe(
      'уже в чате, сделано'
    )
  })
})

function waiting(over: Partial<PulseWaiting>): PulseWaiting {
  return {
    id: 'w1',
    direction: 'on-them',
    personId: null,
    project: null,
    title: 'Q',
    detail: null,
    source: 'agent',
    sourceRef: 'slack:DAAAA0001:1700000000.000100',
    status: 'open',
    dueAt: null,
    resolution: null,
    createdAt: 1,
    resolvedAt: null,
    agentSessionId: 'asker',
    paneKey: null,
    worktreeId: null,
    reply: 'yes',
    replyAuthor: 'Ann',
    replyTs: '1700000100.000100',
    repliedAt: 2,
    replyDeliveredAt: 3,
    ...over
  }
}

describe('hq-ai-marks: a passed answer', () => {
  it('stands for its own message and its parts, in the place its link names', () => {
    expect(
      hqWaitingAnswerMessages(
        waiting({
          replyLink: 'https://acme.slack.com/archives/DBBBB0002/p1700000100000100',
          replyParts: ['1700000200.000200']
        })
      )
    ).toEqual([
      { channel: 'DBBBB0002', ts: '1700000100.000100' },
      { channel: 'DBBBB0002', ts: '1700000200.000200' }
    ])
    expect(hqWaitingAnswerMessages(waiting({}))).toEqual([
      { channel: 'DAAAA0001', ts: '1700000100.000100' }
    ])
  })

  it('none for a skipped answer, a reaction answer, or one with no place', () => {
    expect(hqWaitingAnswerMessages(waiting({ replySkipped: true }))).toEqual([])
    expect(
      hqWaitingAnswerMessages(waiting({ reply: '(a reaction on the question, no text)' }))
    ).toEqual([])
    expect(hqWaitingAnswerMessages(waiting({ replyTs: null }))).toEqual([])
    expect(hqWaitingAnswerMessages(waiting({ sourceRef: null, replyLink: null }))).toEqual([])
  })

  it('reached the chat it was sent to, else the asker', () => {
    expect(hqWaitingAnswerChat(waiting({ replyDeliveredTo: 'picked' }))).toBe('picked')
    expect(hqWaitingAnswerChat(waiting({}))).toBe('asker')
  })
})

describe('hq-ai-marks: a chat’s reply in a thread', () => {
  it('took the thread’s root; not a new thread, nor the top level of a DM', () => {
    expect(hqThreadRootOfReply('slack:C1:100.1', '200.2')).toEqual({ channel: 'C1', ts: '100.1' })
    expect(hqThreadRootOfReply('slack:C1:100.1', '100.1')).toBeNull()
    expect(hqThreadRootOfReply('slack:D1:', '200.2')).toBeNull()
  })
})
