import { describe, expect, it, vi } from 'vitest'
import type { PulseWaiting } from '../../shared/pulse-types'
import {
  hqMarkSightings,
  hqPassMarkedAnswers,
  type HqAnswerMarks,
  type HqAnswerMarkState,
  type HqAnswerPass,
  type HqIntakeAnswer
} from './hq-intake-answers'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import { hqMarkedAnswerOutcome } from './hq-waiting-reply-pass'

const NOW = Date.UTC(2026, 11, 5, 9, 30)
const WEEK = 7 * 24 * 60 * 60_000
const TS = '1796400000.000100'
const KEY = `hq-intake:C0AAAAAAAAA:${TS}`

const answerDraft: HqIntakeDraft = {
  channel: 'C0AAAAAAAAA',
  ts: TS,
  threadTs: '1796390000.000100',
  author: 'Ann',
  authorSlackId: 'U1',
  venue: 'channel',
  text: 'Done, the release is out',
  links: [],
  files: [],
  permalink: null,
  at: NOW - 8 * 60 * 60_000
}
const answers: HqIntakeAnswer[] = [
  { channel: 'C0AAAAAAAAA', authorSlackId: 'U1', at: answerDraft.at, ts: TS, waitingId: 'w1' }
]

function memoryMarks(started = true): HqAnswerMarks & { rows: Map<string, HqAnswerMarkState> } {
  const rows = new Map<string, HqAnswerMarkState>()
  let on = started
  return {
    rows,
    of: (key) => rows.get(key) ?? null,
    mark: (key, state) => {
      if (!rows.has(key)) {
        rows.set(key, state)
      }
    },
    started: () => on,
    start: () => {
      on = true
    }
  }
}

function run(pass: HqAnswerPass, marks: HqAnswerMarks, full = true) {
  const passAnswer = vi.fn(async () => pass)
  const taken = vi.fn()
  const notes: string[] = []
  return {
    passAnswer,
    taken,
    notes,
    go: () =>
      hqPassMarkedAnswers(
        {
          passAnswer,
          taken,
          now: () => NOW,
          noteMark: (_key, outcome) => void notes.push(outcome),
          answerMarks: marks
        },
        [answerDraft],
        answers,
        WEEK,
        { full, at: NOW }
      )
  }
}

describe('hqPassMarkedAnswers: a 👾 on an answer already passed (fix 05.12)', () => {
  it('routes a 👾 on an answer Orca+ passed before the mark, once, without a second pass try', async () => {
    const marks = memoryMarks()
    const first = run('delivered', marks)
    expect([...(await first.go())]).toEqual([TS])
    expect(first.notes).toEqual(['answer passed before the 👾, routed as a 👾'])
    expect(marks.rows.get(KEY)).toBe('routed')
    expect(first.taken).not.toHaveBeenCalled()
    // Why: the card stays a 👾 card on the next polls, and no feed line is written again.
    const again = run('delivered', marks)
    expect([...(await again.go())]).toEqual([TS])
    expect(again.passAnswer).not.toHaveBeenCalled()
  })

  it('a 👾 that passed the answer itself is never routed by the next polls', async () => {
    const marks = memoryMarks()
    const first = run('passed', marks)
    expect([...(await first.go())]).toEqual([])
    expect(first.taken).toHaveBeenCalledTimes(1)
    expect(marks.rows.get(KEY)).toBe('settled')
    // The next poll: the waiting now reads «delivered» — this 👾 is the one that delivered it.
    const next = run('delivered', marks)
    expect([...(await next.go())]).toEqual([])
    expect(next.passAnswer).not.toHaveBeenCalled()
  })

  it('a pass running at the same moment (gone) routes nothing, now or later', async () => {
    const marks = memoryMarks()
    const race = run('gone', marks)
    expect([...(await race.go())]).toEqual([])
    expect(race.notes).toEqual(['answer passed before'])
    expect(marks.rows.get(KEY)).toBe('settled')
    const later = run('delivered', marks)
    expect([...(await later.go())]).toEqual([])
  })

  it('the first full read settles the 👾s already on delivered answers, then the record starts', async () => {
    const marks = memoryMarks(false)
    const partial = run('delivered', marks, false)
    expect([...(await partial.go())]).toEqual([])
    expect(marks.started()).toBe(false)
    expect(marks.rows.get(KEY)).toBe('settled')
    const full = run('delivered', marks, true)
    await full.go()
    expect(marks.started()).toBe(true)
    // A 👾 made after the record started on another delivered answer is routed.
    const fresh = { ...answerDraft, ts: '1796430000.000100' }
    const routed = await hqPassMarkedAnswers(
      {
        passAnswer: async () => 'delivered',
        now: () => NOW,
        answerMarks: marks
      },
      [fresh],
      [{ ...answers[0], ts: fresh.ts }],
      WEEK,
      { full: true, at: NOW }
    )
    expect([...routed]).toEqual([fresh.ts])
  })

  it('with no record wired, a delivered answer stays unrouted as before', async () => {
    const passAnswer = vi.fn(async (): Promise<HqAnswerPass> => 'delivered')
    const routed = await hqPassMarkedAnswers(
      { passAnswer, now: () => NOW },
      [answerDraft],
      answers,
      WEEK
    )
    expect([...routed]).toEqual([])
  })
})

describe('hqMarkSightings (Codex P1: when a 👾 was made)', () => {
  it('a mark the previous full read lacked was made after it began; the first read knows none', () => {
    const sightings = hqMarkSightings()
    sightings.observe(['a'], 100, true)
    expect(sightings.madeAfter('a')).toBeNull()
    sightings.observe(['a', 'b'], 200, true)
    expect(sightings.madeAfter('b')).toBe(100)
    sightings.observe(['b'], 300, true)
    expect(sightings.madeAfter('b')).toBe(100)
    expect(sightings.madeAfter('c')).toBeNull()
  })

  it('a quick read proves no absence; a push gives the exact reaction time', () => {
    const sightings = hqMarkSightings()
    sightings.observe(['a'], 100, true)
    sightings.observe([], 150, false)
    sightings.observe(['a', 'b'], 200, true)
    // Why: the quick read at 150 lacked `b`, but it reads one page — the bound stays the full read's.
    expect(sightings.madeAfter('b')).toBe(100)
    sightings.pushed('c', 170)
    sightings.observe(['a', 'b', 'c'], 300, true)
    expect(sightings.madeAfter('c')).toBe(170)
    sightings.pushed('d', null)
    expect(sightings.madeAfter('d')).toBeNull()
  })

  it('passes the bound to the pass of each marked answer', async () => {
    const sightings = hqMarkSightings()
    const passAnswer = vi.fn(async (): Promise<HqAnswerPass> => 'gone')
    const deps = { passAnswer, now: () => NOW, sightings }
    await hqPassMarkedAnswers(deps, [], answers, WEEK, { full: true, at: NOW - 30_000 })
    await hqPassMarkedAnswers(deps, [answerDraft], answers, WEEK, { full: true, at: NOW })
    expect(passAnswer).toHaveBeenCalledWith(
      answers[0].waitingId,
      TS,
      expect.objectContaining({ markedAfter: NOW - 30_000 })
    )
  })
})

describe('hqMarkedAnswerOutcome', () => {
  const waiting = (over: Partial<PulseWaiting>): PulseWaiting =>
    ({ id: 'w1', replyTs: TS, replyDeliveredAt: null, ...over }) as PulseWaiting

  it('delivered only when the waiting had reached its chat before the 👾 was made', () => {
    const gone = { ok: false, reason: 'gone' } as const
    const after = NOW - 500
    expect(hqMarkedAnswerOutcome(gone, waiting({ replyDeliveredAt: NOW - 1000 }), TS, after)).toBe(
      'delivered'
    )
    // Codex P1: a pass that ended after the 👾 (and before this poll) answered that 👾.
    expect(hqMarkedAnswerOutcome(gone, waiting({ replyDeliveredAt: NOW }), TS, after)).toBe('gone')
    // When the 👾 was made is not known: nothing is routed.
    expect(hqMarkedAnswerOutcome(gone, waiting({ replyDeliveredAt: NOW - 1000 }), TS)).toBe('gone')
    // A pass running in parallel: not delivered yet when read.
    expect(hqMarkedAnswerOutcome(gone, waiting({}), TS, after)).toBe('gone')
    // Skipped: reached no chat (Skip, a thanks, sent by the owner himself).
    expect(
      hqMarkedAnswerOutcome(gone, waiting({ replyDeliveredAt: 1, replySkipped: true }), TS, after)
    ).toBe('gone')
    // A newer answer took its place.
    expect(
      hqMarkedAnswerOutcome(gone, waiting({ replyDeliveredAt: 1, replyTs: '1.2' }), TS, after)
    ).toBe('gone')
    expect(hqMarkedAnswerOutcome(gone, null, TS, after)).toBe('gone')
    expect(hqMarkedAnswerOutcome({ ok: true }, waiting({}), TS)).toBe('passed')
    expect(hqMarkedAnswerOutcome({ ok: false, reason: 'no-chat' }, waiting({}), TS)).toBe('no-chat')
  })
})
