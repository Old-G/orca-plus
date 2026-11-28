import { describe, expect, it } from 'vitest'
import { hqPlusReadsFor, hqPlusSameAs } from './use-hq-plus-data'

describe('hqPlusSameAs (13.11)', () => {
  it('tells a repeated answer from a new one, ignoring the field that changes on every call', () => {
    const last = { current: new Map<string, string>() }
    expect(hqPlusSameAs(last, 'feed', { rows: [1], now: 1 }, 'now')).toBe(false)
    expect(hqPlusSameAs(last, 'feed', { rows: [1], now: 2 }, 'now')).toBe(true)
    expect(hqPlusSameAs(last, 'feed', { rows: [1, 2], now: 3 }, 'now')).toBe(false)
    expect(hqPlusSameAs(last, 'waits', { rows: [1, 2] })).toBe(false)
  })
})

describe('hqPlusReadsFor (P1c)', () => {
  it('rereads everything on the timer, a button or an unknown write', () => {
    const all = ['feed', 'waits', 'people', 'sessions', 'stats', 'upcoming', 'chatLinks']
    expect(hqPlusReadsFor()).toEqual(all)
    expect(hqPlusReadsFor(null)).toEqual(all)
    expect(hqPlusReadsFor({ entities: null })).toEqual(all)
  })

  it('a journal line rereads the feed and its neighbours, not the waits, people or automations', () => {
    expect(hqPlusReadsFor({ entities: ['journal'] })).toEqual([
      'feed',
      'sessions',
      'stats',
      'chatLinks'
    ])
  })

  it('a person rereads only the people; a draft or a decision nothing', () => {
    expect(hqPlusReadsFor({ entities: ['person'] })).toEqual(['people'])
    expect(hqPlusReadsFor({ entities: ['draft', 'decision'] })).toEqual([])
    expect(hqPlusReadsFor({ entities: ['waiting'] })).toEqual([
      'feed',
      'waits',
      'people',
      'sessions',
      'stats',
      'chatLinks'
    ])
  })
})
