import { afterEach, describe, expect, it } from 'vitest'
import { onPulseChanged } from './pulse-change-events'
import { PulseCore } from './pulse-core'
import { addInboxItem, getInboxItem, markInboxDone } from './pulse-inbox'
import { hqIntakeBellItem, readHqIntake, type HqIntake } from '../../../shared/hq-slack-intake'
import { hqJoinDm } from '../../../shared/hq-dm-burst'
import { listInbox } from './pulse-inbox'
import { finishDirectSend, setInboxCard } from './pulse-inbox-card'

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

it('atomically closes only the admitted DM parts and keeps later arrivals available', () => {
  const c = core()
  const line = (ts: string, text: string): HqIntake => ({
    channel: 'DANN01',
    ts,
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'UANN',
    venue: 'dm',
    at: Number(ts) * 1000,
    text,
    files: [],
    links: [],
    permalink: null,
    directRequest: true,
    via: 'mention',
    summary: 'Choose a chat',
    project: null,
    repoId: null
  })
  const a = line('1', 'Please check')
  const b = { ...line('2', 'The totals'), files: ['totals.csv'] }
  const d = line('4', 'for this month')
  const accepted = hqJoinDm([a, d])
  const { record } = addInboxItem(c, { ...hqIntakeBellItem(accepted), kind: 'hq-intake' })
  const extended = hqIntakeBellItem(hqJoinDm([a, b, d]))
  setInboxCard(c, record.id, {
    title: extended.title,
    body: extended.body ?? null,
    refId: extended.refId ?? null
  })
  expect(finishDirectSend(c, record.id, { ...accepted, sourceScope: 'work' })).toBe(true)
  expect(finishDirectSend(c, record.id, accepted)).toBe(false)
  const sent = getInboxItem(c, record.id)!
  expect(sent.doneAction).toBe('sent')
  expect(readHqIntake(sent.refId)).toMatchObject({
    ts: a.ts,
    more: [d.ts],
    text: accepted.text,
    sourceScope: 'work'
  })
  const remaining = listInbox(c)
  expect(remaining).toHaveLength(1)
  expect(readHqIntake(remaining[0].refId)).toMatchObject({
    ts: b.ts,
    text: b.text,
    files: b.files,
    waitingReview: []
  })
})
