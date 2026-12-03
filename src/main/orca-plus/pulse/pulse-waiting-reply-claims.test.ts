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
