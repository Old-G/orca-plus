import { afterEach, describe, expect, it } from 'vitest'
import { onPulseChanged } from './pulse-change-events'
import { PulseCore } from './pulse-core'
import { addInboxItem, getInboxItem, markInboxDone } from './pulse-inbox'
import { setInboxCard } from './pulse-inbox-card'

const open: PulseCore[] = []
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})
function core(): PulseCore {
  let n = 0
  const c = new PulseCore(':memory:', { now: () => 1_000, newId: () => `id${++n}` })
  open.push(c)
  return c
}

describe('setInboxCard: an open card rewritten in place (owner 10.12)', () => {
  it('takes new title, body and payload; a closed card stays as it was', () => {
    const c = core()
    const { record: item } = addInboxItem(c, {
      kind: 'hq-intake',
      title: 'To work: Ann',
      body: 'old',
      refId: '{"a":1}',
      dedupeKey: 'k1'
    })
    const heard: unknown[] = []
    const off = onPulseChanged((change) => heard.push(change))
    setInboxCard(c, item.id, { title: 'To work: Ann', body: 'new', refId: '{"a":2}' })
    off()
    // Why (Codex 10.12): the board hears the rewrite.
    expect(heard).toHaveLength(1)
    expect(getInboxItem(c, item.id)).toMatchObject({ body: 'new', refId: '{"a":2}', doneAt: null })
    markInboxDone(c, item.id)
    setInboxCard(c, item.id, { title: 'x', body: 'later', refId: null })
    expect(getInboxItem(c, item.id)).toMatchObject({ title: 'To work: Ann', body: 'new' })
  })
})
