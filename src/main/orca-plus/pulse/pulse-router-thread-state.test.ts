import { afterEach, describe, expect, it } from 'vitest'
import { PulseCore } from './pulse-core'
import { incomingHash } from '../../hq-today/hq-incoming-hold'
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

function card(
  c: PulseCore,
  ts: string,
  done: { at: number; action: string } | null,
  createdAt = 1000
): void {
  c.db
    .prepare(
      "INSERT INTO inbox (id, kind, title, ref_id, dedupe_key, created_at, done_at, done_action) VALUES (?, 'hq-intake', 't', ?, ?, ?, ?, ?)"
    )
    .run(
      `i-${ts}`,
      JSON.stringify({
        channel: 'D1',
        ts,
        threadTs: ts === ROOT ? null : ROOT,
        at: Number(ts)
      }),
      `hq-intake:D1:${ts}`,
      createdAt,
      done?.at ?? null,
      done?.action ?? null
    )
}
const handled = (c: PulseCore): boolean | undefined => routerThreadState(c, lookup)?.handled

describe('router thread state', () => {
  it.each([
    ['sent', true],
    ['skipped', true],
    ['router-sent', false],
    ['done', false],
    ['note-closed', false],
    ['gone', false]
  ])('a thread is handled only when the owner closed it himself: %s → %s', (action, expected) => {
    const c = core()
    expect(handled(c)).toBe(false)
    card(c, ROOT, { at: 1_500, action })
    expect(handled(c)).toBe(expected)
    card(c, '1200.000100', { at: 1_600, action: 'skipped' })
    expect(handled(c)).toBe(expected)
    card(c, '1300.000100', null)
    expect(handled(c)).toBe(false)
  })

  it.each(['accepted', 'skipped'])(
    'a card the review chat %s is not closed by the owner',
    (state) => {
      const c = core()
      card(c, ROOT, { at: 1_500, action: state === 'skipped' ? 'skipped' : 'sent' })
      expect(handled(c)).toBe(true)
      c.db
        .prepare(
          "INSERT INTO hq_incoming_operations (operation, item, snapshot, state, provider, changes) VALUES ('o', ?, 's', ?, 'slack', 0)"
        )
        .run(incomingHash(`i-${ROOT}`), state)
      expect(handled(c)).toBe(false)
    }
  )

  it('a card settled after the reply, or the reply’s own card, does not handle the thread', () => {
    const c = core()
    card(c, ROOT, { at: 2_500, action: 'sent' })
    expect(handled(c)).toBe(false)
    const own = core()
    card(own, '2000.000100', { at: 1_900, action: 'sent' })
    expect(handled(own)).toBe(false)
  })

  it('an earlier request whose card came up only later leaves the thread open', () => {
    const c = core()
    card(c, ROOT, { at: 1_500, action: 'sent' })
    card(c, '1900.000100', null, 2_100)
    expect(handled(c)).toBe(false)
    const later = core()
    card(later, ROOT, { at: 1_500, action: 'sent' })
    card(later, '2100.000100', null, 1_900)
    expect(handled(later)).toBe(true)
  })

  it('reads our whole last turn, and our own opening message handles nothing', () => {
    const c = core()
    c.db
      .prepare(
        "INSERT INTO conversations (id, key, title, created_at, last_at) VALUES ('c', ?, 't', 1, 1)"
      )
      .run(`slack:D1:${ROOT}`)
    const say = (ts: string, at: number, direction: 'in' | 'out', text: string): void => {
      c.db
        .prepare(
          "INSERT INTO conversation_messages (conversation_id, ts, direction, text, reader, at) VALUES ('c', ?, ?, ?, 'r', ?)"
        )
        .run(ts, direction, text, at)
    }
    say(ROOT, 1_000, 'out', 'The new form is live')
    say('2000.000100', 2_000, 'in', 'The button is gone')
    expect(routerThreadState(c, lookup)).toMatchObject({
      handled: false,
      ours: ['The new form is live']
    })
    say('1200.000100', 1_200, 'in', 'How do I export?')
    say('1500.000100', 1_500, 'out', 'From the menu')
    say('1600.000100', 1_600, 'out', 'I suggest we add a button')
    expect(routerThreadState(c, lookup)?.ours).toEqual([
      'I suggest we add a button',
      'From the menu'
    ])
  })

  it('says nothing when the records cannot be read', () => {
    const c = core()
    card(c, ROOT, { at: 1_500, action: 'sent' })
    c.db.exec('DROP TABLE waitings')
    expect(routerThreadState(c, lookup)).toBeNull()
  })
})
