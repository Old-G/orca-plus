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
import { hqIntakeKey } from '../../shared/hq-slack-intake'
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
    correct: (key) => {
      if (rows.get(key) === 'settled') {
        rows.set(key, 'routed')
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
        { full, complete: full, at: NOW }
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
      { full: true, complete: true, at: NOW }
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
  it('a mark the last complete read lacked was made after it began; the first read knows none', () => {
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
    // Why: the quick read at 150 lacked `b`, but it reads one page — the bound stays the complete read's.
    expect(sightings.madeAfter('b')).toBe(100)
    sightings.pushed('c', 170)
    sightings.observe(['a', 'b', 'c'], 300, true)
    expect(sightings.madeAfter('c')).toBe(170)
    sightings.pushed('d', null)
    expect(sightings.madeAfter('d')).toBeNull()
  })

  it('a mark the pass left out of its drafts was still seen by the read', async () => {
    const sightings = hqMarkSightings()
    const deps = { now: () => NOW, sightings }
    const read = { full: true, complete: true, at: NOW - 30_000, marked: [answerDraft] }
    await hqPassMarkedAnswers(deps, [], answers, WEEK, read)
    await hqPassMarkedAnswers(deps, [answerDraft], answers, WEEK, { ...read, at: NOW })
    expect(sightings.madeAfter(KEY)).toBeNull()
  })

  it('a doubted 👾 is rechecked once, only after its exact time comes', () => {
    const sightings = hqMarkSightings()
    sightings.doubt('a')
    expect(sightings.recheck('a')).toBe(false)
    sightings.pushed('a', 100)
    expect(sightings.exact('a')).toBe(true)
    expect(sightings.recheck('a')).toBe(true)
    expect(sightings.recheck('a')).toBe(false)
    sightings.pushed('b', 100)
    expect(sightings.recheck('b')).toBe(false)
  })

  it('passes the bound to the pass of each marked answer', async () => {
    const sightings = hqMarkSightings()
    const passAnswer = vi.fn(async (): Promise<HqAnswerPass> => 'gone')
    const deps = { passAnswer, now: () => NOW, sightings }
    await hqPassMarkedAnswers(deps, [], answers, WEEK, {
      full: true,
      complete: true,
      at: NOW - 30_000
    })
    await hqPassMarkedAnswers(deps, [answerDraft], answers, WEEK, {
      full: true,
      complete: true,
      at: NOW
    })
    expect(passAnswer).toHaveBeenCalledWith(
      answers[0].waitingId,
      TS,
      expect.objectContaining({ markedAfter: NOW - 30_000 })
    )
  })
})

describe("hqPassMarkedAnswers: Slack's push lands after the read (Codex P1 05.12)", () => {
  // The answer reached its chat at DELIVERED, after the previous full read and before the 👾.
  const PREVIOUS = NOW - 60_000
  const DELIVERED = NOW - 40_000
  const MARKED = NOW - 20_000
  const passed = { ok: false, reason: 'gone' } as const
  const waiting = { id: 'w1', replyTs: TS, replyDeliveredAt: DELIVERED } as PulseWaiting

  function setup(delivered = DELIVERED) {
    const sightings = hqMarkSightings()
    const marks = memoryMarks()
    const notes: string[] = []
    const passAnswer = vi.fn(
      async (_id: string, replyTs: string, place?: { markedAfter?: number | null }) =>
        hqMarkedAnswerOutcome(
          passed,
          { ...waiting, replyDeliveredAt: delivered },
          replyTs,
          place?.markedAfter ?? null
        )
    )
    const deps = {
      passAnswer,
      now: () => NOW,
      noteMark: (_key: string, outcome: string) => void notes.push(outcome),
      answerMarks: marks,
      sightings
    }
    const poll = (drafts: HqIntakeDraft[], at: number, full: boolean) =>
      hqPassMarkedAnswers(deps, drafts, answers, WEEK, { full, complete: full, at })
    return { sightings, marks, notes, passAnswer, poll }
  }

  it('a 👾 the read saw before its push is settled for now, then routed when the push shows it came after the answer', async () => {
    const { sightings, marks, notes, passAnswer, poll } = setup()
    await poll([], PREVIOUS, true)
    // The read lists the 👾 before Socket Mode delivers it: its bound is the previous read, before the answer went.
    expect([...(await poll([answerDraft], NOW, true))]).toEqual([])
    expect(marks.rows.get(KEY)).toBe('settled')
    sightings.pushed(KEY, MARKED)
    // The push's quick read decides it again with Slack's own time.
    expect([...(await poll([answerDraft], NOW + 1_000, false))]).toEqual([TS])
    expect(marks.rows.get(KEY)).toBe('routed')
    expect(notes).toEqual([
      'answer passed before',
      "answer passed before the 👾, routed as a 👾 (Slack's push, late)"
    ])
    // Routed stays a 👾 card, with no further pass try.
    expect([...(await poll([answerDraft], NOW + 30_000, true))]).toEqual([TS])
    expect(passAnswer).toHaveBeenCalledTimes(2)
  })

  it('a late push showing the 👾 came before the answer went keeps it settled, and it is not decided a third time', async () => {
    const { sightings, marks, passAnswer, poll } = setup(MARKED + 5_000)
    await poll([], PREVIOUS, true)
    await poll([answerDraft], NOW, true)
    sightings.pushed(KEY, MARKED)
    expect([...(await poll([answerDraft], NOW + 1_000, false))]).toEqual([])
    expect(marks.rows.get(KEY)).toBe('settled')
    sightings.pushed(KEY, MARKED)
    expect([...(await poll([answerDraft], NOW + 2_000, false))]).toEqual([])
    expect(passAnswer).toHaveBeenCalledTimes(2)
  })

  it("a 👾 settled on Slack's exact time is final; one settled on a bound with no push asks nothing more", async () => {
    const exact = setup(MARKED + 5_000)
    exact.sightings.pushed(KEY, MARKED)
    await exact.poll([answerDraft], NOW, true)
    exact.sightings.pushed(KEY, MARKED)
    await exact.poll([answerDraft], NOW + 1_000, false)
    expect(exact.passAnswer).toHaveBeenCalledTimes(1)
    const silent = setup()
    await silent.poll([], PREVIOUS, true)
    await silent.poll([answerDraft], NOW, true)
    await silent.poll([answerDraft], NOW + 30_000, true)
    expect(silent.passAnswer).toHaveBeenCalledTimes(1)
    expect(silent.marks.rows.get(KEY)).toBe('settled')
  })

  it('a push landing while the pass runs still reopens the 👾', async () => {
    const { sightings, marks, passAnswer, poll } = setup()
    passAnswer.mockImplementationOnce(async () => {
      sightings.pushed(KEY, MARKED)
      return 'gone'
    })
    await poll([], PREVIOUS, true)
    await poll([answerDraft], NOW, true)
    expect([...(await poll([answerDraft], NOW + 1_000, false))]).toEqual([TS])
    expect(marks.rows.get(KEY)).toBe('routed')
  })
})

describe('hqPassMarkedAnswers: 👾 and 🆕 kept apart (Codex P2 05.12)', () => {
  it('a 🆕-only message is no sighting of a 👾; a 👾 under a 🆕 is', async () => {
    const sightings = hqMarkSightings()
    const deps = {
      passAnswer: async (): Promise<HqAnswerPass> => 'gone',
      now: () => NOW,
      sightings
    }
    const hidden = { ...answerDraft, ts: '1796400000.000200' }
    await hqPassMarkedAnswers(
      deps,
      [
        { ...answerDraft, newMark: true },
        { ...hidden, newMark: true, intakeMark: true }
      ],
      answers,
      WEEK,
      { full: true, complete: true, at: NOW - 60_000 }
    )
    await hqPassMarkedAnswers(deps, [answerDraft, hidden], answers, WEEK, {
      full: true,
      complete: true,
      at: NOW
    })
    // The 👾 came after the 🆕-only read: its bound is that read. The 👾 under the 🆕 was there all along.
    expect(sightings.madeAfter(KEY)).toBe(NOW - 60_000)
    expect(sightings.madeAfter(hqIntakeKey(hidden))).toBeNull()
  })
})

describe('hqPassMarkedAnswers: a live 👾 during the record start (Codex P2 05.12)', () => {
  it('a 👾 whose push proves it came after the delivery is routed even before the record starts', async () => {
    const marks = memoryMarks(false)
    const sightings = hqMarkSightings()
    sightings.pushed(KEY, NOW - 10_000)
    const routed = await hqPassMarkedAnswers(
      { passAnswer: async () => 'delivered', now: () => NOW, answerMarks: marks, sightings },
      [answerDraft],
      answers,
      WEEK,
      { full: true, complete: true, at: NOW }
    )
    expect([...routed]).toEqual([TS])
    expect(marks.rows.get(KEY)).toBe('routed')
    expect(marks.started()).toBe(true)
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

describe('hqPassMarkedAnswers: a message a chat already has (owner 09.12)', () => {
  it('is not passed again — it goes on to the «Already in work» check', async () => {
    const passAnswer = vi.fn(async (): Promise<HqAnswerPass> => 'passed')
    const toRoute = await hqPassMarkedAnswers(
      { passAnswer, now: () => NOW, answerMarks: memoryMarks(), aiHas: () => true },
      [answerDraft],
      answers,
      WEEK,
      { full: true, complete: true, at: NOW }
    )
    expect(passAnswer).not.toHaveBeenCalled()
    expect([...toRoute]).toEqual([TS])
  })
})
