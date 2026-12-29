import { legacyPromptHeld } from './hq-incoming-hold'
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqWaitingReplyBellItems } from '../../shared/hq-waiting-reply-bell'
import { hqIntakeBellItem, type HqIntake } from '../../shared/hq-slack-intake'
import { isIncomingReview } from '../../shared/hq-incoming-review'
import {
  bindIncomingHold,
  holdIntake,
  holdWaiting,
  incomingKeys,
  waitingKeys
} from './hq-incoming-hold'
import { incomingPolicy } from './hq-incoming-policy'
import { passHqWaitingReply } from './hq-waiting-reply-pass'
import { withIncomingOrigin, originKey } from './hq-incoming-origin'
import { runHqBellActionOnDesktop, setHqDesktopSender } from './hq-request-on-desktop'
import { runIntakeTurn } from './hq-intake-turn'
import { hqMarkedAnswerOutcome } from './hq-waiting-reply-pass'

let dir = ''
let db: PulseDb
afterEach(() => {
  bindIncomingHold(undefined)
  setHqDesktopSender(null)
  db?.close()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
  dir = ''
})
const at = 1792200000000
const source = 'https://synthetic.slack.com/archives/C12345678/p1792200000000000'
const answer =
  'https://synthetic.slack.com/archives/C12345678/p1792200010000000?thread_ts=1792200000.000000'
const ts = '1792200010.000000'
function open() {
  dir ||= mkdtempSync(join(tmpdir(), 'board-hold-'))
  db = new PulseDb(join(dir, 'lab.db'))
  const store = db.intake.reviews
  const policy = incomingPolicy(() => ({ hqPath: dir }), dir, store)
  bindIncomingHold({ active: () => policy.mode() === 'manual', held: store.held, item: store.item })
  return { policy, store }
}
function intake(): HqIntake {
  return {
    channel: 'C12345678',
    ts,
    venue: 'channel',
    author: 'Reader',
    authorSlackId: 'U12345678',
    threadTs: '1792200000.000000',
    permalink: answer,
    at,
    text: 'Sample answer',
    project: null,
    repoId: null,
    summary: 'Review',
    links: [],
    files: []
  }
}
function record() {
  const asked = db.addWaiting({
    title: 'Sample question?',
    source: 'slack',
    direction: 'on-them',
    sourceRef: source,
    agentSessionId: 'sample'
  })
  const waiting = db.recordWaitingReply(
    asked.id,
    withIncomingOrigin(
      { ts, link: answer, text: 'Sample answer', author: 'Reader', authorId: 'U12345678' },
      { sourceAccount: 'connection-a' }
    )
  )!
  const item = hqWaitingReplyBellItems([waiting], () => null)[0]
  return { waiting, item }
}
it('defaults to legacy and fails closed on malformed activation, denied settings and missing ownership', () => {
  const { policy } = open()
  expect(policy.mode()).toBe('legacy')
  writeFileSync(join(dir, 'incoming-review.json'), '{')
  expect(incomingPolicy(() => ({ hqPath: dir }), dir).mode()).toBe('manual')
  expect(
    incomingPolicy(() => {
      throw new Error('offline')
    }, dir).mode()
  ).toBe('manual')
  expect(incomingPolicy(() => ({ hqPath: null }), dir).set('legacy')).toBe(false)
  expect(policy.set('manual')).toBe(true)
  expect(incomingPolicy(() => ({ hqPath: dir }), dir).mode()).toBe('manual')
})
it('persists a single held answer across a mode change and restart, including all fragments and old client actions', async () => {
  let { policy, store } = open()
  policy.set('manual')
  const card = db.addInboxItem(hqIntakeBellItem(intake())).record
  const { waiting, item } = record()
  const merged = db.addInboxItem(item)
  expect(merged.created).toBe(false)
  expect(merged.record.id).toBe(card.id)
  expect(merged.record.kind).toBe('hq-waiting-reply')
  expect(isIncomingReview(merged.record)).toBe(true)
  db.syncInboxKind('hq-waiting-reply', [])
  expect(db.listInbox()).toHaveLength(1)
  expect(db.addInboxItem(hqIntakeBellItem(intake())).created).toBe(false)
  expect(store.origin(originKey(`waiting:${waiting.id}`, ts))).toMatchObject({
    sourceAccount: 'connection-a'
  })
  expect(policy.set('legacy')).toBe(true)
  db.close()
  ;({ policy, store } = open())
  expect(policy.mode()).toBe('legacy')
  expect(holdWaiting(waiting)).toBe(true)
  expect(holdIntake({ ...intake(), ts: '1792200011.000000', more: [ts] })).toBe(true)
  expect(holdIntake({ ...intake(), ts: '1792200011.000000' })).toBe(false)
  expect(holdIntake({ ...intake(), channel: 'gmail' })).toBe(false)
  expect(holdIntake({ ...intake(), pasted: true })).toBe(false)
  expect(() => db.markInboxDone(card.id, 'sent')).toThrow()
  expect(() => db.closeWaiting(waiting.id, 'resolved')).toThrow()
  expect(db.markWaitingReplyDelivered(waiting.id, ts)).toBeNull()
  setHqDesktopSender(() => true)
  expect((await runHqBellActionOnDesktop(card.id, 'reply-deliver', () => true)).ok).toBe(false)
  let sends = 0
  const pass = await passHqWaitingReply(
    {
      listOpen: () => db.listWaitings(),
      deliver: async () => {
        sends++
        return true
      },
      markDelivered: () => {
        sends++
      }
    },
    waiting.id,
    ts
  )
  expect(hqMarkedAnswerOutcome(pass, waiting, ts)).toBe('gone')
  expect(sends).toBe(0)
  expect(
    store.claim(
      {
        item: merged.record,
        keys: waitingKeys(waiting),
        operation: 'one',
        provider: 'slack',
        changes: 0
      },
      true
    )
  ).toBe(true)
  expect(db.listWaitings()[0].replySkipped).toBe(true)
  expect(db.listInbox()).toHaveLength(0)
  expect(store.stats()).toMatchObject({ skipped: 1, open: 0, accepted: 0, edited: 0 })
  expect(policy.set('manual')).toBe(true)
  expect(holdIntake({ ...intake(), ts: '1792200011.000000' })).toBe(true)
})
it('claims an event before launch and resolves once, without acknowledging its successor', () => {
  const { policy, store } = open()
  policy.set('manual')
  const { waiting, item } = record()
  const openItem = db.addInboxItem(item).record
  const keys = waitingKeys(waiting)
  const claim = { item: openItem, keys, operation: 'one', provider: 'slack' as const, changes: 7 }
  expect(store.claim(claim)).toBe(true)
  expect(store.bind('one', 'chat')).toBe(true)
  expect(store.bind('one', 'second')).toBe(false)
  expect(store.claim({ ...claim, operation: 'two' })).toBe(false)
  expect(store.begin('one', openItem.id, 'chat')).toBe(true)
  expect(store.settle('one', openItem.id, 'queued', 'chat', 'q')).toBe('queued')
  expect(store.stats().pending).toBe(1)
  expect(store.settle('one', openItem.id, 'accepted', 'second')).toBe('unknown')
  const next = '1792200020.000000'
  db.recordWaitingReply(waiting.id, {
    author: 'Reader',
    ts: next,
    text: 'Second',
    link: source,
    keepUnread: true
  })
  expect(store.settle('one', openItem.id, 'accepted', 'chat')).toBe('accepted')
  expect(store.settle('one', openItem.id, 'accepted', 'chat')).toBe('accepted')
  expect(store.stats()).toMatchObject({
    accepted: 1,
    edited: 1,
    untouched: 0,
    changedTarget: 1,
    changedWork: 1,
    changedText: 1,
    pending: 0
  })
  expect(db.listWaitings()[0]).toMatchObject({ replyTs: next, replyDeliveredAt: null })
  expect(db.listInbox()).toHaveLength(0)
  expect(store.status(openItem.id)?.session).not.toBe('chat')
})
it('refuses an outdated card, ignores unrelated input, and blocks the old intake sender before launching', async () => {
  const { policy, store } = open()
  policy.set('manual')
  const card = intake()
  const item = db.addInboxItem(hqIntakeBellItem(card)).record
  db.setInboxCard(item.id, {
    title: 'Changed',
    body: 'Updated',
    refId: JSON.stringify({ ...card, text: 'Changed' })
  })
  expect(
    store.claim({
      item,
      keys: incomingKeys(item),
      operation: 'obsolete',
      provider: 'slack',
      changes: 0
    })
  ).toBe(false)
  let launches = 0
  await expect(
    runIntakeTurn(db.intake.turns, {
      card,
      scope: 'room',
      validate: () => {},
      prompt: 'test',
      target: async () => {
        launches++
        return null
      }
    })
  ).rejects.toThrow('Feed')
  expect(launches).toBe(0)
  expect(isIncomingReview(db.addInboxItem({ kind: 'report', title: 'Other' }).record)).toBe(false)
})
it('keeps an activated site in manual mode if its policy disappears before restart', () => {
  const first = open()
  first.policy.set('manual')
  rmSync(join(dir, 'incoming-review.json'))
  db.close()
  const second = open()
  expect(second.policy.mode()).toBe('manual')
  expect(second.policy.warning()).toBeTruthy()
  expect(second.policy.set('legacy')).toBe(true)
  expect(second.policy.warning()).toBeUndefined()
  db.close()
  expect(open().policy.mode()).toBe('legacy')
})

it('protects the interval between the reader transaction and bell sync without blocking unrelated legacy sends', () => {
  const { policy } = open()
  policy.set('manual')
  const { waiting, item } = record()
  expect(db.listInbox()).toHaveLength(0)
  policy.set('legacy')
  expect(holdWaiting(waiting)).toBe(true)
  expect(holdIntake(intake())).toBe(true)
  const card = db.addInboxItem(item).record
  expect(isIncomingReview(card)).toBe(true)
  expect(legacyPromptHeld('Other task', [card])).toBe(false)
  expect(legacyPromptHeld(`Source: ${answer}`, [card])).toBe(true)
})
it('revokes old preparations atomically on restart and never releases a submission with an unknown result', () => {
  let { policy, store } = open()
  policy.set('manual')
  const item = db.addInboxItem(hqIntakeBellItem(intake())).record
  const keys = incomingKeys(item)
  const claim = { item, keys, operation: 'pending', provider: 'slack' as const, changes: 0 }
  expect(store.claim(claim)).toBe(true)
  expect(store.bind('pending', 'empty-chat')).toBe(true)
  db.close()
  ;({ policy, store } = open())
  store.recoverUnsubmitted()
  expect(store.begin('pending', item.id, 'empty-chat')).toBe(false)
  expect(store.prior(keys)).toBeNull()
  policy.set('legacy')
  expect(holdIntake(intake())).toBe(true)
  expect(store.claim({ ...claim, operation: 'retry', session: 'chat' })).toBe(true)
  expect(store.begin('retry', item.id, 'chat')).toBe(true)
  expect(store.abandon('retry', item.id)).toBe(false)
  db.close()
  ;({ store } = open())
  store.recoverUnsubmitted()
  expect(store.prior(keys)?.state).toBe('unknown')
  expect(store.claim({ ...claim, operation: 'third' })).toBe(false)
  expect(store.claim({ ...claim, operation: 'skip' }, true)).toBe(false)
})
it('lets the owner skip after an aborted launch but refuses a late admission from that launch', () => {
  const { policy, store } = open()
  policy.set('manual')
  const item = db.addInboxItem(hqIntakeBellItem(intake())).record
  const claim = {
    item,
    keys: incomingKeys(item),
    operation: 'a',
    provider: 'slack' as const,
    changes: 0
  }
  expect(store.claim(claim)).toBe(true)
  expect(store.abandon('a', item.id)).toBe(true)
  expect(store.bind('a', 'late')).toBe(false)
  expect(store.claim({ ...claim, operation: 'skip' }, true)).toBe(true)
  expect(store.stats()).toMatchObject({ skipped: 1, accepted: 0, pending: 0 })
})
it('persists an authenticated legacy withdrawal across a restart and leaves its event held for the owner', () => {
  let { policy, store } = open()
  policy.set('manual')
  const { waiting, item } = record()
  const card = db.addInboxItem(item).record
  const operation = 'old-attempt'
  const keys = waitingKeys(waiting)
  const claim = {
    item: card,
    operation,
    keys,
    session: 'first',
    provider: 'slack' as const,
    changes: 0,
    previous: 'withdrawn' as const
  }
  expect(store.claim(claim)).toBe(false)
  store.legacy(operation, 'first')
  expect(store.claim({ ...claim, session: 'other' })).toBe(false)
  expect(store.claim(claim)).toBe(true)
  db.close()
  ;({ policy, store } = open())
  policy.set('legacy')
  expect(store.legacyWithdrawn(operation)).toBe(true)
  expect(store.held(keys)).toBe(true)
  expect(store.prior(keys)).toBeNull()
  expect(db.listInbox()).toHaveLength(1)
  expect(db.listWaitings()[0].replyDeliveredAt).toBeNull()
  expect(
    store.claim({ item: card, operation: 'next', keys, provider: 'slack', changes: 0 }, true)
  ).toBe(true)
  expect(store.stats()).toMatchObject({ accepted: 0, skipped: 1, pending: 0 })
})
