import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { HqJournalInput } from '../../shared/hq-journal'
import type { PulseWaiting } from '../../shared/pulse-types'
import { hqRouterFeedbackEnabledAt } from './hq-router-feedback-deps'
import {
  hqRouterAnswerFeedback,
  hqRouterDoneFeedback,
  hqRouterDoneSince,
  hqRouterDoneText,
  type HqRouterFeedbackDeps
} from './hq-router-feedback'

function deps(live: Record<string, string> = {}) {
  const seen = new Set<string>()
  const lines: HqJournalInput[] = []
  const d = {
    journal: (input: HqJournalInput) => {
      if (seen.has(input.dedupeKey ?? '')) {
        return false
      }
      seen.add(input.dedupeKey ?? '')
      lines.push(input)
      return true
    },
    chatName: (id: string) => `acme/${id}`,
    liveChat: (id: string) => live[id] ?? id,
    ack: vi.fn(async () => {}),
    holdThanks: vi.fn()
  } satisfies HqRouterFeedbackDeps
  return { d, lines }
}
const waiting = {
  id: 'w1',
  title: 'invoice for Bob?',
  agentSessionId: 's1',
  project: 'acme'
} as PulseWaiting
const place = { channel: 'C1', ts: '2.0', threadTs: '1.0' }

describe('router feedback: 👾 on an answer', () => {
  it('passed → «ушло в» line, ✅ and a thanks card in the thread, once', async () => {
    const { d, lines } = deps({ s1: 's2' })
    await hqRouterAnswerFeedback(d, 'passed', { waiting, place })
    await hqRouterAnswerFeedback(d, 'passed', { waiting, place })
    expect(lines.map((l) => [l.title, l.sessionId])).toEqual([
      ['ушло в acme/s2: ответ на «invoice for Bob?»', 's2']
    ])
    expect(d.ack).toHaveBeenCalledTimes(1)
    expect(d.ack).toHaveBeenCalledWith('C1', '2.0')
    expect(d.holdThanks).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'C1', threadTs: '1.0', text: 'Спасибо!' })
    )
  })

  it('gone → «уже ушло в <чат> раньше» with the chat to open, no ✅', async () => {
    const { d, lines } = deps()
    await hqRouterAnswerFeedback(d, 'gone', { waiting, place })
    expect(lines[0]).toMatchObject({
      title: 'уже ушло в acme/s1 раньше: ответ на «invoice for Bob?»',
      sessionId: 's1',
      kind: 'router.outcome'
    })
    expect(d.ack).not.toHaveBeenCalled()
  })

  it('writes nothing for a chat-closed answer (it is routed like any 👾)', async () => {
    const { d, lines } = deps()
    await hqRouterAnswerFeedback(d, 'chat-closed', { waiting, place })
    expect(lines).toEqual([])
  })
})

describe('router feedback: task done', () => {
  const card = {
    key: 'slack:C1:5.0',
    chat: 's1',
    card: 'Ann: fix the report',
    chatName: 'acme/s1',
    project: 'acme',
    report: 'DONE: report fixed.'
  }
  it('a closed chat thanks once with what it reported; a handed-over one waits', async () => {
    const { d, lines } = deps({ s9: 's10' })
    const run = () =>
      hqRouterDoneFeedback({
        ...d,
        closedCards: () => [card, { ...card, key: 'slack:C1:6.0', chat: 's9' }],
        slackPlace: (key) => ({ channel: 'C1', ts: key.split(':')[2]!, threadTs: null })
      })
    expect(await run()).toBe(1)
    expect(await run()).toBe(0)
    expect(lines.map((l) => l.title)).toEqual(['сделано: acme/s1 · Ann: fix the report'])
    expect(d.holdThanks).toHaveBeenCalledWith(
      expect.objectContaining({
        threadTs: '5.0',
        text: 'Сделано: report fixed. Спасибо!',
        fingerprint: 'own:router-thanks:C1:5.0'
      })
    )
  })

  it('says a bare «Сделано» when the chat left no report', () => {
    expect(hqRouterDoneText(null)).toBe('Сделано. Спасибо!')
  })
})

describe('router feedback R5c: no burst of ✅ on turning it on', () => {
  const DAY = 24 * 60 * 60_000
  it('reaches a day back, never before the feedback first ran', () => {
    expect(hqRouterDoneSince(10 * DAY, 9.9 * DAY, DAY)).toBe(9.9 * DAY)
    expect(hqRouterDoneSince(10 * DAY, 2 * DAY, DAY)).toBe(9 * DAY)
  })

  it('keeps the first run as the mark across restarts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'router-feedback-'))
    try {
      const path = join(dir, 'sub', 'since')
      expect(hqRouterFeedbackEnabledAt(path, 1_000)).toBe(1_000)
      expect(hqRouterFeedbackEnabledAt(path, 5_000)).toBe(1_000)
      expect(readFileSync(path, 'utf-8').trim()).toBe('1000')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a ✅ Slack refused (no scope yet) is not put later in a batch after a reconnect', async () => {
    const { d } = deps()
    const card = {
      key: 'slack:C1:7.0',
      chat: 's1',
      card: 'Ann: fix',
      chatName: 'acme/s1',
      project: 'acme',
      report: null
    }
    const run = () =>
      hqRouterDoneFeedback({
        ...d,
        closedCards: () => [card],
        slackPlace: () => ({ channel: 'C1', ts: '7.0', threadTs: null })
      })
    d.ack.mockRejectedValueOnce(new Error('missing_scope'))
    expect(await run()).toBe(1)
    expect(await run()).toBe(0)
    expect(d.ack).toHaveBeenCalledTimes(1)
  })
})

describe('router feedback R5c: «Сделано» only from a DONE report', () => {
  const base = {
    key: 'slack:C1:8.0',
    chat: 's1',
    card: 'Ann: fix',
    chatName: 'acme/s1',
    project: 'acme',
    report: 'DONE: fixed'
  }
  it('a chat that closed on BLOCKED / NEEDS DECISION gets no line, ✅ or card', async () => {
    const { d, lines } = deps()
    const thanked = await hqRouterDoneFeedback({
      ...d,
      closedCards: () => [{ ...base, unfinished: true }],
      slackPlace: () => ({ channel: 'C1', ts: '8.0', threadTs: null })
    })
    expect(thanked).toBe(0)
    expect(lines).toEqual([])
    expect(d.ack).not.toHaveBeenCalled()
    expect(d.holdThanks).not.toHaveBeenCalled()
  })

  it('strips a chat-title prefix before DONE / ГОТОВО', () => {
    expect(hqRouterDoneText('acme/w1: DONE — report fixed.')).toBe(
      'Сделано: report fixed. Спасибо!'
    )
    expect(hqRouterDoneText('ГОТОВО: отчёт починен')).toBe('Сделано: отчёт починен. Спасибо!')
  })
})
