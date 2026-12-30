import { describe, expect, it } from 'vitest'
import { chatTag, WorkSlotCounter, type WorkSlotRecord } from './work-slot-counter'

const MIN = 60_000

function counter(limit = 8) {
  const clock = { now: 0 }
  const log: WorkSlotRecord[] = []
  const slots = new WorkSlotCounter({
    limit,
    now: () => clock.now,
    kindOf: () => 'worker',
    record: (entry) => log.push(entry)
  })
  const at = (ms: number, act: () => void) => {
    clock.now = ms
    slots.tick()
    act()
  }
  const working = (id: string, on: boolean) => slots.observe(id, on)
  /** A whole turn started from the queue. */
  const begin = (id: string) => {
    slots.granted(id, 'queue')
    working(id, true)
    slots.parked(id)
  }
  const names = new Map(
    [
      'a',
      'b',
      'c',
      'warm',
      'self',
      'mine',
      ...Array.from({ length: 9 }, (_, i) => `c${i + 1}`)
    ].map((id) => [chatTag(id), id])
  )
  const waits = (mode: 'hard' | 'soft') =>
    log.flatMap((r) =>
      r.event === 'wait' && r.mode === mode ? [[names.get(r.chat), r.waitMs, r.end]] : []
    )
  return { slots, log, at, begin, working, waits }
}

describe('who holds a work slot', () => {
  it('a granted chat holds one slot before its turn, and still one while the turn runs', () => {
    const { slots, begin } = counter()
    slots.granted('a', 'queue')
    expect(slots.busy).toBe(1)
    begin('a')
    expect(slots.busy).toBe(1)
  })

  it('keeps the slot between parking and a late working status, without a free/busy flicker', () => {
    const { slots, log, at, working } = counter()
    slots.granted('a', 'queue')
    slots.parked('a')
    at(1_000, () => working('a', false)) // An old row republished in the gap.
    expect(slots.busy).toBe(1)
    at(1_500, () => working('a', true))
    at(9_000, () => {})
    expect(slots.busy).toBe(1)
    expect(log.filter((r) => r.event === 'busy' || r.event === 'free')).toHaveLength(1)
  })

  it('a start that failed gives the slot back', () => {
    const { slots, at } = counter()
    slots.granted('a', 'queue')
    slots.parked('a')
    at(2_000, () => {})
    expect(slots.busy).toBe(0)
  })

  it('a new grant in the gap is not released by the old one', () => {
    const { slots, at } = counter()
    slots.granted('a', 'queue')
    slots.parked('a')
    at(1_000, () => slots.granted('a', 'queue'))
    at(30_000, () => {})
    expect(slots.busy).toBe(1)
  })

  it('an ended turn, a question or a gone process frees the slot at once', () => {
    const { slots, begin, working } = counter()
    begin('a')
    working('a', false)
    expect(slots.busy).toBe(0)
  })

  it('a closed chat frees the slot even while granted', () => {
    const { slots } = counter()
    slots.granted('a', 'queue')
    slots.closed('a')
    expect(slots.busy).toBe(0)
  })
})

describe('who would wait under a limit', () => {
  it('the ninth chat waits until a slot frees; the eighth does not', () => {
    const { at, begin, working, waits } = counter(8)
    for (let i = 1; i <= 9; i++) {
      begin(`c${i}`)
    }
    expect(waits('hard')).toEqual([])
    at(3 * MIN, () => working('c1', false))
    expect(waits('hard')).toEqual([['c9', 3 * MIN, 'slot']])
    expect(waits('soft')).toEqual([['c9', 3 * MIN, 'slot']])
  })

  it('the soft limit lets a chat in after five minutes, the hard one does not', () => {
    const { at, begin, waits } = counter(1)
    begin('a')
    begin('b')
    at(12 * MIN, () => {})
    expect(waits('soft')).toEqual([['b', 5 * MIN, 'deadline']])
    expect(waits('hard')).toEqual([])
  })

  it('a delayed chat holds its slot as long as it really worked, so the next one waits for it', () => {
    const { at, begin, working, waits } = counter(1)
    begin('a')
    begin('b')
    begin('c')
    at(2 * MIN, () => working('b', false)) // b worked 2 min in life; under the limit it starts at 4.
    at(4 * MIN, () => working('a', false))
    at(20 * MIN, () => {})
    expect(waits('hard')).toEqual([
      ['b', 4 * MIN, 'slot'],
      ['c', 6 * MIN, 'slot']
    ])
  })

  it('a second message to a waiting chat keeps its place instead of queueing twice', () => {
    const { log, at, begin, working, waits } = counter(1)
    begin('a')
    begin('b')
    at(1 * MIN, () => working('b', false))
    at(2 * MIN, () => begin('b'))
    at(3 * MIN, () => working('a', false))
    expect(log.filter((r) => r.event === 'queue' && r.mode === 'hard')).toHaveLength(1)
    expect(waits('hard')).toEqual([['b', 3 * MIN, 'slot']])
  })

  it("the owner's message and a turn the agent opened itself never wait but take a slot", () => {
    const { slots, at, begin, working, waits } = counter(1)
    begin('a')
    slots.granted('mine', 'owner')
    working('self', true)
    begin('b')
    at(1 * MIN, () => working('a', false))
    expect(waits('hard')).toEqual([]) // Two others still hold more than the limit.
    slots.closed('mine')
    at(2 * MIN, () => working('self', false))
    expect(waits('hard')).toEqual([['b', 2 * MIN, 'slot']])
  })

  it("the owner's message lets a waiting chat through", () => {
    const { slots, at, begin, waits } = counter(1)
    begin('a')
    begin('b')
    at(1 * MIN, () => slots.granted('b', 'owner'))
    expect(waits('hard')).toEqual([['b', 1 * MIN, 'owner']])
  })

  it('a warm chat whose status says working before its message is granted still waits', () => {
    const { slots, at, begin, working, waits } = counter(1)
    begin('a')
    working('warm', true)
    at(100, () => slots.granted('warm', 'queue'))
    at(1 * MIN, () => working('a', false))
    expect(waits('hard')).toEqual([['warm', 1 * MIN - 100, 'slot']])
  })

  it('a turn the agent opened holds its slot from its real start', () => {
    const { at, begin, working, waits } = counter(1)
    working('self', true)
    at(1 * MIN, () => begin('b'))
    at(2 * MIN, () => working('self', false))
    expect(waits('hard')).toEqual([['b', 1 * MIN, 'slot']])
  })
})

it('gives chats whose ids start alike different tags', () => {
  expect(chatTag('bot-group-member-1')).not.toBe(chatTag('bot-group-member-2'))
})
