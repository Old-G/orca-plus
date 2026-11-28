import { describe, expect, it } from 'vitest'
import {
  applyHqFeedDelta,
  readHqFeedDelta,
  type HqFeedDeltaCopy
} from '../../../../shared/hq-feed-delta'
import type { HqFeedResult } from '../../../../shared/hq-plus-screen'
import { HqFeedDeltaEncoder } from './hq-feed-delta-encoder'

const entry = (id: string, body = id) => ({ id, body }) as never
const card = (id: string, title = id) => ({ id, title }) as never
const talk = (id: string, title = id) => ({ id, key: id, title, messages: [] }) as never

function feed(over: Partial<HqFeedResult> = {}): HqFeedResult {
  return {
    entries: [entry('e1'), entry('e2'), entry('e3')],
    sessions: [{ sessionId: 's1', state: 'working' } as never],
    inbox: [card('c1'), card('c2')],
    now: 1,
    ledger: { conversations: [talk('t1')], waitingPlaces: { w1: 't1' } },
    ...over
  }
}

/** One round trip as the screen does it: the answer through JSON, then onto the copy. */
function step(
  encoder: HqFeedDeltaEncoder,
  result: HqFeedResult,
  copy: HqFeedDeltaCopy | null
): { copy: HqFeedDeltaCopy | null; sent: number } {
  const wire = JSON.stringify({ delta: encoder.encode(result, copy?.version ?? '') })
  const delta = readHqFeedDelta(JSON.parse(wire))
  if (!delta) {
    throw new Error('no delta')
  }
  const rows = delta.parts
    ? Object.values(delta.parts).reduce((sum, part) => sum + Object.keys(part.rows).length, 0)
    : 0
  return { copy: applyHqFeedDelta(delta, copy), sent: rows }
}

describe('hq.feed delta (P1c)', () => {
  it('sends every row first, then only what changed, and keeps unchanged rows the same objects', () => {
    const encoder = new HqFeedDeltaEncoder()
    const first = step(encoder, feed(), null)
    expect(first.sent).toBe(7)
    expect(first.copy?.result).toEqual(feed())

    const changed = feed({
      entries: [entry('e0'), entry('e1'), entry('e2', 'edited'), entry('e3')],
      now: 2
    })
    const second = step(encoder, changed, first.copy)
    expect(second.sent).toBe(2)
    expect(second.copy?.result).toEqual(changed)
    expect(second.copy?.result.entries[1]).toBe(first.copy?.result.entries[0])
    expect(second.copy?.result.inbox).toEqual(first.copy?.result.inbox)
    expect(second.copy?.result.inbox[0]).toBe(first.copy?.result.inbox[0])
  })

  it('drops a removed row and keeps the new order', () => {
    const encoder = new HqFeedDeltaEncoder()
    const first = step(encoder, feed(), null)
    const next = feed({ inbox: [card('c2')], entries: [entry('e3'), entry('e1')] })
    const second = step(encoder, next, first.copy)
    expect(second.sent).toBe(0)
    expect(second.copy?.result).toEqual(next)
  })

  it('answers «same» when nothing changed, and the screen keeps its copy', () => {
    const encoder = new HqFeedDeltaEncoder()
    const first = step(encoder, feed(), null)
    const second = step(encoder, feed({ now: 99 }), first.copy)
    expect(second.copy).toBe(first.copy)
  })

  it('sends every row again for a version it does not know (another run, evicted)', () => {
    const stale = step(new HqFeedDeltaEncoder(), feed(), null).copy
    const encoder = new HqFeedDeltaEncoder()
    const again = step(encoder, feed(), stale)
    expect(again.sent).toBe(7)
    expect(again.copy?.result).toEqual(feed())
  })

  it('forgets all but the last 8 versions', () => {
    const encoder = new HqFeedDeltaEncoder()
    const first = step(encoder, feed(), null).copy
    for (let n = 0; n < 8; n += 1) {
      encoder.encode(feed({ entries: [entry(`x${n}`)] }), '')
    }
    expect(step(encoder, feed(), first).sent).toBe(7)
  })

  it('a delta against another copy does not apply; the screen then asks again whole', () => {
    const encoder = new HqFeedDeltaEncoder()
    const a = step(encoder, feed(), null).copy
    const b = step(encoder, feed({ inbox: [] }), null).copy
    const delta = readHqFeedDelta(
      JSON.parse(JSON.stringify({ delta: encoder.encode(feed(), a?.version ?? '') }))
    )
    expect(delta && applyHqFeedDelta(delta, b)).toBeNull()
  })

  it('keys a repeated id apart, so each copy of it survives', () => {
    const encoder = new HqFeedDeltaEncoder()
    const twice = feed({ entries: [entry('e1'), entry('e1', 'again')] })
    const first = step(encoder, twice, null)
    expect(first.copy?.result.entries).toEqual(twice.entries)
    const second = step(encoder, twice, first.copy)
    expect(second.copy).toBe(first.copy)
  })

  it('a feed without a ledger comes back without one', () => {
    const encoder = new HqFeedDeltaEncoder()
    const bare = feed({ ledger: undefined })
    delete bare.ledger
    expect(step(encoder, bare, null).copy?.result).toEqual(bare)
  })

  it('an answer without a delta is not one', () => {
    expect(readHqFeedDelta(feed())).toBeNull()
    expect(
      readHqFeedDelta({ delta: { version: 'v', basis: null, same: false, now: 1 } })
    ).toBeNull()
  })
})
