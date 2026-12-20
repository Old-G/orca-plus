import { describe, expect, it } from 'vitest'
import { HQ_AUTONOMY_REFUSED_NOTE } from './hq-autonomy'
import type { HqRouteAction } from './hq-routing'
import { hqFixNowSummary } from './hq-fix-now'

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

describe('«Fix now» result line', () => {
  it('names the chats it opened and what was already handled', () => {
    expect(
      hqFixNowSummary({
        actions: [
          action({}),
          action({ project: 'kite', kind: 'continue' }),
          action({ project: 'zen', kind: 'suggest', sessionId: null, note: 'autonomy 0' }),
          action({ project: 'web', sessionId: null, note: 'no repo' })
        ],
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
      ok: true,
      // Why: web did not start, so the report stays open for another «Fix now».
      complete: false,
      text: 'Opened 1 fixing chat: acme-api (start not confirmed yet — press Fix now again) · handed to today’s chat: kite (start not confirmed yet — press Fix now again) · asks you first: zen (autonomy 0) · did not start: web (no repo) · already handled: orca-custom P1 (6fca74d8ee)'
    })
  })

  // Codex 05.12, round 17: the owner fixes the file and presses «Fix now» again.
  it('names a refused autonomy.yaml and keeps the report open', () => {
    expect(
      hqFixNowSummary({
        actions: [
          action({
            project: 'zen',
            kind: 'suggest',
            sessionId: null,
            note: HQ_AUTONOMY_REFUSED_NOTE,
            refused: true
          })
        ],
        handled: []
      })
    ).toEqual({ ok: true, complete: false, text: 'Asks you first: zen (autonomy.yaml refused)' })
  })

  // Codex 07.12 r2: a project still starting from the last pass replaces the note, not the refusal.
  it('keeps the report open for a refusal whose note a busy project replaced', () => {
    expect(
      hqFixNowSummary({
        actions: [
          action({
            project: 'zen',
            kind: 'suggest',
            sessionId: null,
            note: 'still starting from the last pass',
            refused: true
          })
        ],
        handled: []
      }).complete
    ).toBe(false)
  })

  it('says so when nothing was left, and when the report has nothing at all', () => {
    expect(
      hqFixNowSummary({
        actions: [],
        handled: [{ project: 'kite', title: '[P1] Cap', address: 'kite/codex-fix', commit: null }]
      })
    ).toEqual({
      ok: true,
      complete: true,
      text: 'All P0–P2 findings already handled — kite P1 (kite/codex-fix)'
    })
    expect(hqFixNowSummary({ actions: [], handled: [] })).toEqual({
      ok: false,
      complete: false,
      text: 'This report has no findings in the journal.'
    })
  })

  // Owner 09.12: «Fix now» fixes P0–P2 (P2 since 20.12); the line says how many minor ones it left.
  it('names the minor findings it left', () => {
    expect(hqFixNowSummary({ actions: [action({})], handled: [], minorLeft: 9 })).toEqual({
      ok: true,
      complete: false,
      text: 'Opened 1 fixing chat: acme-api (start not confirmed yet — press Fix now again) · minor left: 9 (fixed only on your request)'
    })
    expect(
      hqFixNowSummary({
        actions: [],
        handled: [{ project: 'kite', title: '[P1] Cap', address: 'kite/codex-fix', commit: null }],
        minorLeft: 2
      }).text
    ).toBe(
      'All P0–P2 findings already handled — kite P1 (kite/codex-fix) · minor left: 2 (fixed only on your request)'
    )
  })

  it('closes a report of minor findings alone without opening a chat', () => {
    expect(hqFixNowSummary({ actions: [], handled: [], minorLeft: 74 })).toEqual({
      ok: true,
      complete: true,
      text: 'No P0–P2 — 74 minor findings left, fixed only on your request'
    })
  })

  it('keeps the report open when the journal read was cut at its limit', () => {
    const summary = hqFixNowSummary({ actions: [], handled: [], minorLeft: 3, partial: true })
    expect(summary.complete).toBe(false)
    expect(summary.text).toContain('press Fix now again')
  })

  it('a fixing chat that never started keeps the report open', () => {
    const summary = hqFixNowSummary({
      actions: [],
      handled: [],
      minorLeft: 0,
      startFailed: [
        {
          project: 'acme-api',
          address: 'a/b',
          sessionId: 's',
          findings: ['e-1'],
          attempts: 1,
          state: 'waiting',
          nextAt: 1
        }
      ]
    })
    expect(summary.complete).toBe(false)
  })

  it('says a still-starting chat has not shown a start, without claiming a resend', () => {
    const summary = hqFixNowSummary({
      actions: [],
      handled: [],
      startFailed: [
        {
          project: 'acme-api',
          address: 'a/b',
          sessionId: 's',
          findings: ['e-1'],
          attempts: 0,
          state: 'unconfirmed',
          nextAt: null
        }
      ]
    })
    expect(summary).toEqual({
      ok: false,
      complete: false,
      text: '1 fixing chat(s) have not shown a start yet — press Fix now again'
    })
  })
})
