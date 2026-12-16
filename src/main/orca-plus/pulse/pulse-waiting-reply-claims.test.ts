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

  it('an answer held when its waiting closes still reaches it once the first is handled', () => {
    const { db, asked, tick } = setup()
    db.recordWaitingReply(asked.id, { text: 'r2a', author: 'Ann', ts: '1.0', keepUnread: true })
    db.recordWaitingReply(asked.id, { text: 'r2b', author: 'Ann', ts: '2.0', keepUnread: true })
    tick()
    db.closeWaiting(asked.id, 'resolved')
    db.markWaitingReplyDelivered(asked.id, '1.0')
    const closed = db.listWaitings({ status: 'resolved' })[0]
    expect([closed?.reply, closed?.replyTs, closed?.replyDeliveredAt]).toEqual(['r2b', '2.0', null])
  })

  it('keeps the old rule for answers that do not ask to be kept', () => {
    const { db, asked } = setup()
    db.recordWaitingReply(asked.id, { text: 'one', author: 'Ann', ts: '1.0' })
    db.recordWaitingReply(asked.id, { text: 'two', author: 'Ann', ts: '2.0' })
    expect(db.listWaitings({ status: 'open' })[0]?.reply).toBe('two')
  })
})
