import { afterEach, describe, expect, it } from 'vitest'
import { PulseCore } from './pulse-core'
import { appendSendEvent } from './pulse-chat-events'
import { routerThreadState } from './pulse-router-thread-state'

const ROOT = '1000.000100'
const lookup = { channel: 'D1', threadTs: ROOT, ts: ['2000.000100'], at: 2_000 }

const open: PulseCore[] = []
function core(): PulseCore {
  const c = new PulseCore(':memory:', { now: () => 5_000, newId: () => 'x' })
  open.push(c)
  return c
}
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})

function card(c: PulseCore, ts: string, done: { at: number; action: string } | null): void {
  c.db
    .prepare(
      "INSERT INTO inbox (id, kind, title, ref_id, dedupe_key, created_at, done_at, done_action) VALUES (?, 'hq-intake', 't', ?, ?, 1000, ?, ?)"
    )
    .run(
      `i-${ts}`,
      JSON.stringify({ channel: 'D1', ts, threadTs: ts === ROOT ? null : ROOT }),
      `hq-intake:D1:${ts}`,
      done?.at ?? null,
      done?.action ?? null
    )
}
const handled = (c: PulseCore): boolean | undefined => routerThreadState(c, lookup)?.handled

describe('router thread state', () => {
  it('counts a settled card or our answer, and nothing else, as handled', () => {
    const settled = core()
    expect(handled(settled)).toBe(false)
    card(settled, ROOT, { at: 1_500, action: 'skipped' })
    expect(handled(settled)).toBe(true)
    card(settled, '1200.000100', null)
    expect(handled(settled)).toBe(false)

    const gone = core()
    card(gone, ROOT, { at: 1_500, action: 'gone' })
    expect(handled(gone)).toBe(false)
    appendSendEvent(gone, {
      key: `slack:D1:${ROOT}`,
      ts: '1700.000100',
      at: 1_700,
      sessionId: 'a',
      decisionId: null
    })
    expect(handled(gone)).toBe(true)
  })

  it('a card settled after the reply, or the reply’s own card, does not handle the thread', () => {
    const c = core()
    card(c, ROOT, { at: 2_500, action: 'sent' })
    expect(handled(c)).toBe(false)
    const own = core()
    card(own, '2000.000100', { at: 1_900, action: 'sent' })
    expect(handled(own)).toBe(false)
  })

  it('says nothing when the records cannot be read', () => {
    const c = core()
    card(c, ROOT, { at: 1_500, action: 'sent' })
    c.db.exec('DROP TABLE waitings')
    expect(routerThreadState(c, lookup)).toBeNull()
  })
})
