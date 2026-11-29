import { describe, expect, it, vi } from 'vitest'
import type { HqJournalInput } from '../../shared/hq-journal'
import type { PulseWaiting } from '../../shared/pulse-types'
import {
  hqRouterAnswerFeedback,
  hqRouterDoneFeedback,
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
