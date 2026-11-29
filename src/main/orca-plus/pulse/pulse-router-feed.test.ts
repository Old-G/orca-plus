import { afterEach, describe, expect, it } from 'vitest'
import { PulseCore } from './pulse-core'
import { listJournal } from './pulse-journal'
import { logRoute } from './pulse-router-graph'
import {
  cancelAutoOutcome,
  logChoice,
  logOutcome,
  rewriteAutoOutcome
} from './pulse-router-outcomes'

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
