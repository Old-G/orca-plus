import { afterEach, describe, expect, it } from 'vitest'
import { PulseCore } from './pulse-core'
import { listJournal, recordJournal } from './pulse-journal'
import { routerClosedCards, routerReportDone } from './pulse-router-feed'
import { logRoute } from './pulse-router-graph'
import {
  cancelAutoOutcome,
  logChoice,
  logOutcome,
  rewriteAutoOutcome
} from './pulse-router-outcomes'
import { routerEndedElsewhere } from './pulse-router-sends'

const open: PulseCore[] = []
let ids = 0
function core(now = 10_000): PulseCore {
  const c = new PulseCore(':memory:', { now: () => now, newId: () => `id${(ids += 1)}` })
  open.push(c)
  return c
}
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})
function chat(c: PulseCore, id: string, address: string, project: string): void {
  c.db
    .prepare(
      `INSERT INTO sessions (session_id, address, workspace, project, state, opened_at, last_activity_at)
       VALUES (?, ?, 'w', ?, 'working', 1, 1)`
    )
    .run(id, address, project)
}
function card(c: PulseCore, dedupe: string, title: string): void {
  c.db
    .prepare(
      "INSERT INTO inbox (id, kind, title, urgency, actions, dedupe_key, created_at) VALUES (?, 'hq-intake', ?, 'normal', '[]', ?, 1)"
    )
    .run(dedupe, title, dedupe)
}
const lines = (c: PulseCore) =>
  listJournal(c, { kind: 'router.outcome' }).map((e) => ({
    title: e.title,
    sessionId: e.sessionId,
    project: e.project,
    status: e.status
  }))

describe('router feedback: a feed line on every outcome', () => {
  it('writes «ушло: <chat> · <card>» when the owner sends it', () => {
    const c = core()
    chat(c, 's1', 'acme/billing', 'acme')
    card(c, 'hq-intake:C1:111', 'Ann: where is the invoice?')
    logRoute(c, {
      key: 'slack:C1:111',
      at: 9_000,
      how: 'crumb',
      target: 's1',
      top: ['s1'],
      auto: false
    })
    logChoice(c, 'slack:C1:111', 's1', 9_500)
    expect(lines(c)).toEqual([
      {
        title: 'ушло: acme/billing · Ann: where is the invoice?',
        sessionId: 's1',
        project: 'acme',
        status: 'done'
      }
    ])
  })

  it('names the reason when the card did not go', () => {
    const c = core()
    card(c, 'router:C1:222', 'Bob: lunch?')
    logRoute(c, {
      key: 'slack:C1:222',
      at: 9_000,
      how: 'model',
      target: 's1',
      top: ['s1'],
      auto: false
    })
    logOutcome(c, 'slack:C1:222', {
      outcome: 'gone',
      at: 9_500,
      reason: 'mark-removed-or-message-gone'
    })
    expect(lines(c)[0]).toMatchObject({
      title: 'не ушло (метку сняли или сообщение удалено): Bob: lunch?',
      sessionId: null
    })
  })

  it('adds a line when an auto send is moved or cancelled, once per outcome', () => {
    const c = core()
    chat(c, 's1', 'acme/one', 'acme')
    chat(c, 's2', 'acme/two', 'acme')
    logRoute(c, {
      key: 'slack:C1:333',
      at: 9_000,
      how: 'thread',
      target: 's1',
      top: ['s1'],
      auto: true
    })
    rewriteAutoOutcome(c, 'slack:C1:333', {
      chosen: 's1',
      at: 9_100,
      reason: 'send-first',
      by: 'router'
    })
    rewriteAutoOutcome(c, 'slack:C1:333', {
      chosen: 's1',
      at: 9_100,
      reason: 'send-first',
      by: 'router'
    })
    rewriteAutoOutcome(c, 'slack:C1:333', {
      chosen: 's2',
      at: 9_200,
      reason: 'not-mine',
      by: 'router'
    })
    cancelAutoOutcome(c, 'slack:C1:333', 9_300)
    expect(lines(c).map((l) => l.title)).toEqual([
      'не ушло (отменено): C1:333',
      'ушло: acme/two · C1:333',
      'ушло: acme/one · C1:333'
    ])
  })

  it('writes nothing for an outcome older than an hour (back-fill after a restart)', () => {
    const c = core(10 * 60 * 60_000)
    logRoute(c, {
      key: 'slack:C1:444',
      at: 1,
      how: 'crumb',
      target: 's1',
      top: ['s1'],
      auto: false
    })
    logOutcome(c, 'slack:C1:444', { outcome: 'skipped', at: 2, reason: 'skipped' })
    expect(lines(c)).toEqual([])
  })
})

describe('router feedback R5c: the done report of a closed chat', () => {
  function report(
    c: PulseCore,
    id: string,
    at: number,
    title: string,
    needs = 'nobody',
    status: 'open' | 'done' = 'done',
    source = 'chat-report'
  ): void {
    recordJournal(c, [
      {
        workspace: 'w',
        kind: 'chat.report',
        at,
        project: 'acme',
        address: null,
        sessionId: 's1',
        personId: null,
        title,
        needs,
        status,
        replyTo: null,
        refKind: 'session',
        refId: 's1',
        source,
        dedupeKey: `r:${id}`
      }
    ])
  }
  function closedCase(): PulseCore {
    const c = core()
    chat(c, 's1', 'acme/billing', 'acme')
    logRoute(c, {
      key: 'slack:C1:555',
      at: 9_000,
      how: 'crumb',
      target: 's1',
      top: ['s1'],
      auto: false
    })
    logChoice(c, 'slack:C1:555', 's1', 9_100)
    c.db.prepare('UPDATE sessions SET closed_at = 9_900 WHERE session_id = ?').run('s1')
    return c
  }

  it('takes the newest DONE report, not a later chat message that is not one', () => {
    const c = closedCase()
    report(c, '1', 9_200, 'DONE: invoice sent')
    report(c, '2', 9_300, 'acme/billing: one more thing for later', 'owner:reply', 'open')
    expect(routerClosedCards(c, 0)).toMatchObject([
      { key: 'slack:C1:555', report: 'DONE: invoice sent', unfinished: true }
    ])
  })

  it('a last DONE report → not unfinished; a last BLOCKED → unfinished, no report', () => {
    const c = closedCase()
    report(c, '1', 9_200, 'DONE: invoice sent')
    expect(routerClosedCards(c, 0)[0]).toMatchObject({
      report: 'DONE: invoice sent',
      unfinished: false
    })
    const b = closedCase()
    report(b, '3', 9_200, 'acme/billing: BLOCKED — no token')
    expect(routerClosedCards(b, 0)[0]).toMatchObject({ report: null, unfinished: true })
  })

  it('reads a DONE as settled, needing nobody, own report or DONE-marked, never BLOCKED', () => {
    const row = { title: 'invoice sent', needs: 'nobody', status: 'done', source: 'chat-report' }
    expect(routerReportDone(row)).toBe(true)
    expect(routerReportDone({ ...row, source: 'chat-finished' })).toBe(false)
    expect(
      routerReportDone({ ...row, source: 'chat-finished', title: 'acme: w1: DONE — sent' })
    ).toBe(true)
    expect(routerReportDone({ ...row, title: 'NEEDS DECISION: a/b' })).toBe(false)
    expect(routerReportDone({ ...row, title: 'Bob: needs-decision a/b' })).toBe(false)
    expect(routerReportDone({ ...row, needs: 'owner:reply', status: 'open' })).toBe(false)
  })

  it('a plain turn summary gives no «Сделано» text and does not hold the thanks back', () => {
    const c = closedCase()
    report(c, '4', 9_200, 'acme/billing: looked at it', 'nobody', 'done', 'chat-finished')
    expect(routerClosedCards(c, 0)[0]).toMatchObject({ report: null, unfinished: false })
  })

  it('leaves out a chat that closed before the window', () => {
    expect(routerClosedCards(closedCase(), 9_950)).toEqual([])
  })
})

describe('routerEndedElsewhere (Codex r3)', () => {
  it('a «Wrong chat» reroute or a cancel ends the card elsewhere; the router own runner-up does not', () => {
    const c = core()
    const row = (key: string): void =>
      logRoute(c, { key, at: 9_000, how: 'ref', target: 's1', top: ['s1', 's2'], auto: true })
    row('a')
    rewriteAutoOutcome(c, 'a', { chosen: 's2', at: 9_100, reason: 'not-mine', by: 'router' })
    expect(routerEndedElsewhere(c, 'a', 's2')).toBe(false)
    rewriteAutoOutcome(c, 'a', { chosen: 's3', at: 9_200, reason: 'wrong-chat', by: 'owner' })
    expect(routerEndedElsewhere(c, 'a', 's2')).toBe(true)
    row('b')
    cancelAutoOutcome(c, 'b', 9_300)
    expect(routerEndedElsewhere(c, 'b', 's1')).toBe(true)
    expect(routerEndedElsewhere(c, 'none', 's1')).toBe(false)
  })
})
