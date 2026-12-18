import { describe, expect, it } from 'vitest'
import {
  classifyRouterRow,
  countRouterDay,
  dayBounds,
  type RouterDayRow
} from './hq-router-day-count'

const row = (over: Partial<RouterDayRow>): RouterDayRow => ({
  key: 'slack:C1:1.1',
  at: 1000,
  how: 'model',
  target: 'chat-a',
  chosen: 'chat-a',
  outcome: 'sent',
  reason: null,
  chosenOpenedAt: null,
  lastSend: null,
  ...over
})

describe('classifyRouterRow', () => {
  it('counts a send to the offered chat as agreed', () => {
    expect(classifyRouterRow(row({}))).toBe('agreed')
  })
  it('counts a hand-send to another chat as changed', () => {
    expect(classifyRouterRow(row({ chosen: 'chat-b', outcome: 'other' }))).toBe('changed')
  })
  it('counts «Wrong chat» as changed even toward a fresh chat', () => {
    const wrong = row({
      target: 'new',
      chosen: 'chat-n',
      outcome: 'other',
      reason: 'wrong-chat',
      chosenOpenedAt: 5000
    })
    expect(classifyRouterRow(wrong)).toBe('changed')
  })
  it('treats new vs a chat opened after the mark as agreed, but not an older chat', () => {
    const base = { target: 'new', outcome: 'other', chosen: 'chat-n' }
    expect(classifyRouterRow(row({ ...base, chosenOpenedAt: 2000 }))).toBe('agreed')
    expect(classifyRouterRow(row({ ...base, chosenOpenedAt: 500 }))).toBe('changed')
    expect(classifyRouterRow(row({ ...base, chosenOpenedAt: null }))).toBe('changed')
  })
  it('never counts a refusal or the router own no-chat start as a change', () => {
    for (const reason of ['not-mine', 'not-mine-twice']) {
      const refused = row({ outcome: 'other', chosen: 'chat-b', reason })
      expect(classifyRouterRow(refused)).toBe('chat_refused')
    }
    for (const reason of ['no-chat-hq', 'no-chat-project']) {
      const start = row({ target: 'new', outcome: 'other', chosen: 'chat-n', reason })
      expect(classifyRouterRow(start)).toBe('router_start')
    }
  })
  it('counts «OK» on the chat the router moved the card to as agreed', () => {
    const ok = row({ outcome: 'other', chosen: 'chat-b', reason: 'ok', lastSend: 'chat-b' })
    expect(classifyRouterRow(ok)).toBe('agreed')
    expect(classifyRouterRow({ ...ok, lastSend: 'chat-c' })).toBe('changed')
  })
  it('keeps skipped, cancelled, gone and open apart from changes', () => {
    expect(classifyRouterRow(row({ outcome: 'skipped', chosen: null }))).toBe('skipped')
    const closed = row({ outcome: 'sent', chosen: null, reason: 'closed-without-chat' })
    expect(classifyRouterRow(closed)).toBe('skipped')
    const cancelled = row({ outcome: 'cancelled', chosen: null, reason: 'cancelled' })
    expect(classifyRouterRow(cancelled)).toBe('cancelled')
    expect(classifyRouterRow(row({ outcome: 'gone', chosen: null }))).toBe('gone')
    expect(classifyRouterRow(row({ outcome: null, chosen: null }))).toBe('open')
  })
})

describe('countRouterDay', () => {
  it('counts each decision once and lists changes in time order', () => {
    const count = countRouterDay([
      row({ key: 'b', at: 20, outcome: 'other', chosen: 'chat-x' }),
      row({ key: 'a', at: 10, outcome: 'other', chosen: 'chat-y', reason: 'wrong-chat' }),
      row({ key: 'c' })
    ])
    expect(count).toMatchObject({ decisions: 3, changed: 2, agreed: 1 })
    expect(count.changes.map((c) => c.row.key)).toEqual(['a', 'b'])
  })
})

describe('dayBounds', () => {
  it('uses local midnights, so a DST day is 23 hours', () => {
    const [start, end] = dayBounds('2026-12-18')
    expect(new Date(start).toISOString()).toBe('2026-12-17T22:00:00.000Z')
    expect(end - start).toBe(24 * 3600 * 1000)
    const [s2, e2] = dayBounds('2026-03-27')
    expect(new Date(s2).toISOString()).toBe('2026-03-26T22:00:00.000Z')
    expect(e2 - s2).toBe(23 * 3600 * 1000)
  })
})
