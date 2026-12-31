import { describe, expect, it } from 'vitest'
import { HQ_AUTONOMY_REFUSED_NOTE } from './hq-autonomy'
import type { HqRouteAction, HqRouteStartFailed } from './hq-routing'
import { hqFixNowDone, hqFixNowDoneAction, hqFixNowSummary } from './hq-fix-now'

const action = (over: Partial<HqRouteAction>): HqRouteAction => ({
  kind: 'open',
  project: 'acme-api',
  workspace: 'acme',
  findings: ['e-1'],
  level: 2,
  address: 'acme-api/codex-fix-2026-10-24',
  sessionId: 'claude_1',
  note: null,
  ...over
})
const start = (over: Partial<HqRouteStartFailed>): HqRouteStartFailed => ({
  project: 'acme-api',
  address: 'acme-api/codex-fix-2026-10-24',
  sessionId: 'claude_1',
  findings: ['e-1'],
  attempts: 0,
  state: 'unconfirmed',
  nextAt: null,
  ...over
})
const working = (project: string, sessionId: string) => ({ project, address: null, sessionId })

describe('«Fix now» result line', () => {
  // Owner 31.12: the chat had opened and worked, and the card said «press Fix now again» in red.
  it('a chat that answered closes the report and is linked', () => {
    expect(
      hqFixNowSummary({ actions: [action({})], working: [working('acme-api', 'claude_1')] })
    ).toEqual({
      state: 'done',
      sessionId: 'claude_1',
      text: 'Fixing chat is working: acme-api'
    })
  })

  it('a chat found working only while waiting is not «no findings»', () => {
    expect(
      hqFixNowSummary({ actions: [], handled: [], working: [working('acme-api', 'claude_1')] })
    ).toMatchObject({ state: 'done', text: 'Fixing chat is working: acme-api' })
  })

  it('a chat with no answer yet is neither an error nor a reason to press again', () => {
    for (const result of [
      { actions: [action({})], startFailed: [start({})], working: [] },
      // An older host does not look at the start at all.
      { actions: [action({})] },
      { actions: [], startFailed: [start({})] }
    ]) {
      expect(hqFixNowSummary(result)).toEqual({
        state: 'starting',
        sessionId: 'claude_1',
        text: 'Fixing chat opened, no answer from it yet: acme-api'
      })
    }
  })

  it('a slow launch is still opening, not failed', () => {
    expect(
      hqFixNowSummary({
        actions: [action({ sessionId: null, note: 'still starting after 2 min', starting: true })]
      })
    ).toEqual({
      state: 'starting',
      sessionId: null,
      text: 'Fixing chat is still opening: acme-api'
    })
  })

  it('a chat whose start failed is an error the router retries, so no second press is asked', () => {
    const summary = hqFixNowSummary({
      actions: [action({})],
      startFailed: [start({ state: 'waiting', nextAt: 1 })],
      working: []
    })
    expect(summary).toMatchObject({
      state: 'failed',
      text: 'Fixing chat did not start: acme-api — the router sends the task again'
    })
  })

  it('a failed start in a project now at level 0 is an error, not a chat still starting', () => {
    expect(
      hqFixNowSummary({ actions: [], startFailed: [start({ failed: true })], working: [] })
    ).toMatchObject({
      state: 'failed',
      text: 'Fixing chat did not start: acme-api — autonomy 0, the task is not sent again'
    })
  })

  it('a launch that failed asks for another press, also when it stood in for today’s chat', () => {
    for (const kind of ['open', 'continue'] as const) {
      expect(
        hqFixNowSummary({
          actions: [
            action({
              project: 'web',
              kind,
              sessionId: kind === 'open' ? null : 'old',
              note: 'no repo'
            })
          ],
          working: []
        })
      ).toMatchObject({
        state: 'failed',
        text: 'Did not start: web (no repo) — press Fix now again'
      })
    }
  })

  it('names every part of a mixed result', () => {
    expect(
      hqFixNowSummary({
        actions: [
          action({}),
          action({ project: 'kite', kind: 'continue', sessionId: 'claude_2' }),
          action({ project: 'zen', kind: 'suggest', sessionId: null, note: 'autonomy 0' }),
          action({ project: 'web', sessionId: null, note: 'no repo' })
        ],
        working: [working('acme-api', 'claude_1'), working('kite', 'claude_2')],
        handled: [
          {
            project: 'orca-custom',
            title: '[P1] Settle the question',
            address: 'orca-custom/codex-fix-2026-10-23',
            commit: '6fca74d8ee'
          }
        ]
      })
    ).toEqual({
      state: 'failed',
      sessionId: 'claude_1',
      text: '2 fixing chats are working: acme-api, kite · asks you first: zen (autonomy 0) · did not start: web (no repo) — press Fix now again · already handled: orca-custom P1 (6fca74d8ee)'
    })
  })

  // Codex 05.12, round 17: the owner fixes the file and presses «Fix now» again.
  it('names a refused autonomy.yaml and keeps the report open', () => {
    const refused = { project: 'zen', kind: 'suggest', sessionId: null, refused: true } as const
    expect(
      hqFixNowSummary({ actions: [action({ ...refused, note: HQ_AUTONOMY_REFUSED_NOTE })] })
    ).toMatchObject({ state: 'failed', text: 'Asks you first: zen (autonomy.yaml refused)' })
    // Codex 07.12 r2: a project still starting from the last pass replaces the note, not the refusal.
    expect(
      hqFixNowSummary({
        actions: [action({ ...refused, note: 'still starting from the last pass' })]
      }).state
    ).toBe('failed')
  })

  it('says so when nothing was left, and when the report has nothing at all', () => {
    const taken = { project: 'kite', title: '[P1] Cap', address: 'kite/codex-fix', commit: null }
    expect(hqFixNowSummary({ actions: [], handled: [taken], minorLeft: 2 })).toEqual({
      state: 'done',
      sessionId: null,
      text: 'All P0–P2 findings already handled — kite P1 (kite/codex-fix) · minor left: 2 (fixed only on your request)'
    })
    // The second press on a report whose chat works: the chat is named and linked.
    expect(
      hqFixNowSummary({ actions: [], handled: [{ ...taken, sessionId: 'claude_1' }] })
    ).toEqual({
      state: 'done',
      sessionId: 'claude_1',
      text: 'The fixing chat already has them — kite P1 (kite/codex-fix)'
    })
    expect(hqFixNowSummary({ actions: [], handled: [] })).toMatchObject({
      state: 'failed',
      text: 'This report has no findings in the journal.'
    })
  })

  // Owner 09.12: «Fix now» fixes P0–P2 (P2 since 20.12); the line says how many minor ones it left.
  it('closes a report of minor findings alone without opening a chat', () => {
    expect(hqFixNowSummary({ actions: [], handled: [], minorLeft: 74 })).toMatchObject({
      state: 'done',
      text: 'No P0–P2 — 74 minor findings left, fixed only on your request'
    })
  })

  it('keeps the report open when the journal read was cut at its limit', () => {
    const summary = hqFixNowSummary({ actions: [], handled: [], minorLeft: 3, partial: true })
    expect(summary.state).toBe('starting')
    expect(summary.text).toContain('press Fix now again')
  })
})

describe('«Fix now» done action', () => {
  it('carries the chat beside the line, and reads the lines written before it did', () => {
    const summary = { sessionId: 'claude_1', text: 'Fixing chat is working: acme-api' }
    expect(hqFixNowDone(hqFixNowDoneAction(summary))).toEqual(summary)
    expect(hqFixNowDone('fix-now:Opened 1 fixing chat: acme-api')).toEqual({
      sessionId: null,
      text: 'Opened 1 fixing chat: acme-api'
    })
    expect(hqFixNowDone('done')).toBeNull()
  })
})
