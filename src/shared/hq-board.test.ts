import { describe, expect, it } from 'vitest'
import { buildHqBoard, formatHqBoard } from './hq-board'
import { hqPlanRowDone, hqPlanRows } from './hq-plan-rows'
import type { HqLiveSession } from './hq-sessions'

const PLAN = `| # | Task | Project | Chat | Status / waiting for | Budget $ |
|---|---|---|---|---|---|
| A1 | done one | p | aaaaaaaa | DONE: PR #1 | 4 |
| B1 | going one | p | proj/w-b1 (bbbbbbbb) | идёт | 4 |
| B2 | waits lead | p | proj/w-b2 | идёт | 4 |
| B3 | waits owner | p | cccccccc | ждёт: Ann решит | 4 |
| B4 | later | p | — | ждёт: B1 | 4 |
| B5 | owner in chat | p | proj/w-b5 | идёт | 4 |
`

function session(over: Partial<HqLiveSession>): HqLiveSession {
  return {
    sessionId: 'bbbbbbbb-0000-0000-0000-000000000000',
    address: 'proj/w-b1',
    project: 'p',
    workspace: 'w',
    worktreeId: null,
    name: null,
    state: 'working',
    midTurn: true,
    lastActivityAt: 0,
    contextPct: null,
    ownerAt: null,
    onScreen: false,
    tabOpen: true,
    role: 'worker',
    ...over
  }
}

describe('hq board', () => {
  const sessions = [
    session({}),
    session({ sessionId: 'dddddddd-0', address: 'proj/w-b2', state: 'done', midTurn: false }),
    session({ sessionId: 'eeeeeeee-0', address: 'proj/w-b5', state: 'waiting', midTurn: false })
  ]
  const board = buildHqBoard({
    plan: 'plan.md',
    rows: hqPlanRows(PLAN),
    sessions,
    waitings: [
      { direction: 'on-them', title: 'Bob reply', person: 'orca' },
      { direction: 'on-me', title: 'Approve X', person: null }
    ],
    lost: ['proj/w-gone'],
    ownerNames: ['ann']
  })

  it('sorts open rows into the five groups', () => {
    expect(board.going.map((i) => i.id)).toEqual(['B1'])
    expect(board.lead.map((i) => i.id)).toEqual(['B2'])
    expect(board.owner.map((i) => i.id)).toEqual(['B3', 'B5', 'wait'])
    expect(board.people.map((i) => i.text)).toEqual(['Bob reply'])
    expect(board.lost.map((i) => i.id)).toEqual(['proj/w-gone'])
    expect(board.open).toBe(5)
    expect(board.queued).toBe(1)
  })

  it('prints at most 10 lines', () => {
    const text = formatHqBoard(board)
    expect(text.split('\n').length).toBeLessThanOrEqual(10)
    expect(text).toContain('идёт (1): B1')
    expect(text).toContain('ждут лида (1): B2')
    expect(text).toContain('lost (1): proj/w-gone')
  })

  it('clips a long line', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `R${i}`, text: 't' }))
    const text = formatHqBoard({ ...board, going: many })
    expect(text.split('\n').every((l) => l.length < 140)).toBe(true)
  })
})

describe('hqPlanRowDone', () => {
  it.each([
    'DONE: PR #1',
    '✅ влито',
    'влит PR',
    'слито',
    'закрыто',
    'отменён',
    'CANCELLED',
    'CANCEL'
  ])('reads %j as finished', (status) => expect(hqPlanRowDone(status)).toBe(true))
  it.each(['влить после CI', 'закрытие в пятницу', 'идёт', 'ждёт: DONE T1'])(
    'does not read %j as finished',
    (status) => expect(hqPlanRowDone(status)).toBe(false)
  )
})
