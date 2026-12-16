import { afterEach, describe, expect, it } from 'vitest'
import { PulseDb } from './pulse-db'

const open: PulseDb[] = []
afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

describe('waiting reply claims (Codex 03.12)', () => {
  it('keeps every answer link a waiting took, oldest first, though its record names the newest', () => {
    let id = 0
    let now = 1_000_000
    const db = new PulseDb(':memory:', { now: () => now, newId: () => `id-${++id}` })
    open.push(db)
    const asked = db.addWaiting({ direction: 'on-them', title: 'Ready?', source: 'agent' })
    const link = (comment: string) => `https://app.clickup.com/t/86abc?comment=${comment}`
    now += 1_000
    db.recordWaitingReply(asked.id, { text: 'one', author: 'Ann', ts: '1.0', link: link('905') })
    now += 1_000
    db.recordWaitingReply(asked.id, { text: 'two', author: 'Ann', ts: '2.0', link: link('907') })
    db.recordWaitingReply(asked.id, { text: 'no link', author: 'Ann', ts: '3.0' })
    expect(db.listWaitings({ status: 'open' })[0]?.replyLink).toBeNull()
    expect(db.listWaitingReplyClaims(0)).toEqual([
      { waitingId: asked.id, link: link('905') },
      { waitingId: asked.id, link: link('907') }
    ])
    expect(db.listWaitingReplyClaims(now)).toEqual([])
  })
})

describe('an unread answer is not replaced (T5 a)', () => {
  function setup() {
    let id = 0
    let now = 1_000_000
    const db = new PulseDb(':memory:', { now: () => now, newId: () => `id-${++id}` })
    open.push(db)
    const asked = db.addWaiting({ direction: 'on-them', title: 'Ready?', source: 'clickup' })
    const tick = () => {
      now += 1_000
    }
    return { db, asked, tick }
  }

  it('holds a newer answer until the unread one is handled, then makes it the answer', () => {
    const { db, asked, tick } = setup()
    tick()
    db.recordWaitingReply(asked.id, { text: 'r2a', author: 'Ann', ts: '1.0', keepUnread: true })
    tick()
    expect(
      db.recordWaitingReply(asked.id, { text: 'r2b', author: 'Ann', ts: '2.0', keepUnread: true })
    ).not.toBeNull()
    const held = db.listWaitings({ status: 'open' })[0]
    expect([held?.reply, held?.replyTs, held?.replyDeliveredAt]).toEqual(['r2a', '1.0', null])
    // The card of r2a still passes.
    expect(db.markWaitingReplyDelivered(asked.id, '1.0')).not.toBeNull()
    const next = db.listWaitings({ status: 'open' })[0]
    expect([next?.reply, next?.replyTs, next?.replyDeliveredAt, next?.replyNext]).toEqual([
      'r2b',
      '2.0',
      null,
      null
    ])
  })

  it('a newer answer replaces the held one, not the unread one; a repeat changes nothing', () => {
    const { db, asked, tick } = setup()
    db.recordWaitingReply(asked.id, { text: 'r2a', author: 'Ann', ts: '1.0', keepUnread: true })
    db.recordWaitingReply(asked.id, { text: 'r2b', author: 'Ann', ts: '2.0', keepUnread: true })
    tick()
    db.recordWaitingReply(asked.id, {
      text: 'r2b\n\nr2c',
      author: 'Ann',
      ts: '3.0',
      keepUnread: true
    })
    expect(
      db.recordWaitingReply(asked.id, { text: 'r2b', author: 'Ann', ts: '2.0', keepUnread: true })
    ).toBeNull()
    const waiting = db.listWaitings({ status: 'open' })[0]
    expect([waiting?.reply, waiting?.replyNext?.text]).toEqual(['r2a', 'r2b\n\nr2c'])
  })

  it('an answer held when its waiting closes stays held, not promoted nor deleted, once the first is handled (Codex 16.12 r1, r2)', () => {
    const { db, asked, tick } = setup()
    db.recordWaitingReply(asked.id, { text: 'r2a', author: 'Ann', ts: '1.0', keepUnread: true })
    db.recordWaitingReply(asked.id, { text: 'r2b', author: 'Ann', ts: '2.0', keepUnread: true })
    tick()
    db.closeWaiting(asked.id, 'resolved')
    db.markWaitingReplyDelivered(asked.id, '1.0')
    const closed = db.listWaitings({ status: 'resolved' })[0]
    expect([closed?.reply, closed?.replyTs, closed?.replyNext?.text]).toEqual(['r2a', '1.0', 'r2b'])
  })

  it('keeps the old rule for answers that do not ask to be kept', () => {
    const { db, asked } = setup()
    db.recordWaitingReply(asked.id, { text: 'one', author: 'Ann', ts: '1.0' })
    db.recordWaitingReply(asked.id, { text: 'two', author: 'Ann', ts: '2.0' })
    expect(db.listWaitings({ status: 'open' })[0]?.reply).toBe('two')
  })
  it('keeps a visible excerpt of an older held answer a long newer one does not carry (Codex 16.12 e-ed307520)', () => {
    const db = new PulseDb(':memory:')
    const w = db.addWaiting({ direction: 'on-them', title: 'Q', source: 'manual' })
    db.recordWaitingReply(w.id, { text: 'a', author: 'Ann', ts: '1.000100' })
    db.recordWaitingReply(w.id, {
      text: `held ${'h'.repeat(495)}`,
      author: 'Ann',
      ts: '1.000200',
      parts: ['1.000200'],
      keepUnread: true
    })
    const held = db.recordWaitingReply(w.id, {
      text: 'n'.repeat(4_000),
      author: 'Ann',
      ts: '1.000300',
      parts: ['1.000300'],
      keepUnread: true
    })
    const text = held?.replyNext?.text ?? ''
    expect(text.startsWith('held ')).toBe(true)
    expect(text).toContain('nnn')
    expect(text.length).toBeLessThanOrEqual(4_000)
    expect(held?.replyNext?.parts).toEqual(['1.000200', '1.000300'])
  })
  it('keeps a held answer a later batch no longer carries (Codex 16.12 r1)', () => {
    const db = new PulseDb(':memory:')
    const w = db.addWaiting({ direction: 'on-them', title: 'Q', source: 'manual' })
    db.recordWaitingReply(w.id, { text: 'a', author: 'Ann', ts: '1.000100' })
    db.recordWaitingReply(w.id, {
      text: 'b',
      author: 'Ann',
      ts: '1.000200',
      parts: ['1.000200'],
      keepUnread: true
    })
    const held = db.recordWaitingReply(w.id, {
      text: 'c',
      author: 'Ann',
      ts: '1.000300',
      parts: ['1.000300'],
      keepUnread: true
    })
    expect(held?.replyNext).toMatchObject({ text: 'b\n\nc', parts: ['1.000200', '1.000300'] })
    const carried = db.recordWaitingReply(w.id, {
      text: 'b c d',
      author: 'Ann',
      ts: '1.000400',
      parts: ['1.000200', '1.000300', '1.000400'],
      keepUnread: true
    })
    expect(carried?.replyNext?.text).toBe('b c d')
    const partial = db.recordWaitingReply(w.id, {
      text: 'd e',
      author: 'Bob',
      ts: '1.000500',
      parts: ['1.000400', '1.000500'],
      keepUnread: true
    })
    // r2: one shared message is no proof the batch carries the whole held one.
    expect(partial?.replyNext).toMatchObject({ text: 'b c d\n\nd e', author: null })
    const handled = db.markWaitingReplyDelivered(w.id, '1.000100')
    expect(handled).toMatchObject({ reply: 'a' })
    expect(db.getWaiting(w.id)).toMatchObject({
      reply: 'b c d\n\nd e',
      replyNext: null,
      replyDeliveredAt: null
    })
  })
})
