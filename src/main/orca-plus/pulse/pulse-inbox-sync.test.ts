import { afterEach, describe, expect, it } from 'vitest'
import { claudeAuthStopBellItem } from '../../../shared/pulse-bell'
import { createClaudeAuthStopCard } from '../../claude-limit-guard/claude-auth-stop-card'
import { onPulseChanged } from './pulse-change-events'
import { PulseDb } from './pulse-db'
import { INBOX_GONE_ACTION } from './pulse-inbox'

const open: PulseDb[] = []

function openDb(): PulseDb {
  let tick = 1_000
  let id = 0
  const db = new PulseDb(':memory:', { now: () => (tick += 1_000), newId: () => `id-${++id}` })
  open.push(db)
  return db
}

afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

const item = (dedupeKey: string) => ({ kind: 'ignored', title: dedupeKey, dedupeKey })

function openKeys(db: PulseDb): (string | null)[] {
  return db
    .listInbox()
    .map((entry) => entry.dedupeKey)
    .sort()
}

describe('syncInboxKind', () => {
  it('raises the missing items under the synced kind and leaves present ones alone', () => {
    const db = openDb()
    expect(db.syncInboxKind('agent-waiting', [item('a')])).toEqual({ raised: 1, closed: 0 })
    const [first] = db.listInbox()
    expect(first).toMatchObject({ kind: 'agent-waiting', dedupeKey: 'a' })
    expect(db.syncInboxKind('agent-waiting', [item('a'), item('b')])).toEqual({
      raised: 1,
      closed: 0
    })
    expect(openKeys(db)).toEqual(['a', 'b'])
    expect(db.listInbox().find((entry) => entry.dedupeKey === 'a')?.id).toBe(first?.id)
  })

  it('closes items the producer no longer reports as gone, and raises them again if they return', () => {
    const db = openDb()
    db.syncInboxKind('agent-waiting', [item('a'), item('b')])
    expect(db.syncInboxKind('agent-waiting', [item('b')])).toEqual({ raised: 0, closed: 1 })
    expect(openKeys(db)).toEqual(['b'])
    const gone = db.listInbox({ includeDone: true }).find((entry) => entry.dedupeKey === 'a')
    expect(gone?.doneAction).toBe(INBOX_GONE_ACTION)
    expect(db.syncInboxKind('agent-waiting', [item('a'), item('b')])).toEqual({
      raised: 1,
      closed: 0
    })
    expect(openKeys(db)).toEqual(['a', 'b'])
  })

  it('does not raise again a key the user already answered', () => {
    const db = openDb()
    db.syncInboxKind('claude-limit', [item('card-1')])
    const [card] = db.listInbox()
    db.markInboxDone(card!.id, 'dismiss')
    expect(db.syncInboxKind('claude-limit', [item('card-1')])).toEqual({ raised: 0, closed: 0 })
    expect(db.listInbox()).toEqual([])
  })

  it('touches only its own kind', () => {
    const db = openDb()
    db.addInboxItem({ kind: 'handoff', title: 'offer', dedupeKey: 'handoff:1' })
    db.addInboxItem({ kind: 'agent-waiting', title: 'unkeyed' })
    expect(db.syncInboxKind('agent-waiting', [])).toEqual({ raised: 0, closed: 1 })
    expect(openKeys(db)).toEqual(['handoff:1'])
  })

  it('writes the whole sync in one transaction and notifies once', () => {
    const db = openDb()
    db.syncInboxKind('agent-waiting', [item('a'), item('b')])
    let changes = 0
    const off = onPulseChanged(() => {
      changes += 1
    })
    try {
      // Why: a nested BEGIN from the per-item writers would throw here.
      expect(db.syncInboxKind('agent-waiting', [item('c'), item('d')])).toEqual({
        raised: 2,
        closed: 2
      })
    } finally {
      off()
    }
    expect(changes).toBe(1)
    expect(db.syncInboxKind('agent-waiting', [item('c'), item('d')])).toEqual({
      raised: 0,
      closed: 0
    })
  })
})

describe('an HQ+ answer on a closed turn', () => {
  it('replaces the automatic close, never an owner decision', () => {
    const db = openDb()
    const auto = db.addInboxItem({ kind: 'agent-finished', title: 'finished' }).record
    const decided = db.addInboxItem({ kind: 'agent-finished', title: 'finished too' }).record
    db.markInboxDone(auto.id, INBOX_GONE_ACTION)
    db.markInboxDone(decided.id, 'dismiss')
    expect(db.markInboxDone(auto.id, 'reply:(a) Geist').doneAction).toBe('reply:(a) Geist')
    expect(db.markInboxDone(decided.id, 'reply:(a) Geist').doneAction).toBe('dismiss')
  })
  it('keeps one card for a waiting whose answer grows, and a new one once the owner handled it', () => {
    const db = openDb()
    const reply = (ts: string, body: string) => ({
      kind: 'ignored',
      title: 'Ann replied',
      body,
      dedupeKey: `reply:w1:${ts}`,
      replaces: 'reply:w1:'
    })
    db.syncInboxKind('hq-waiting-reply', [reply('1.0', 'Hi')])
    const [first] = db.listInbox()
    db.markInboxRead(first?.id ?? '')
    expect(db.syncInboxKind('hq-waiting-reply', [reply('2.0', 'Hi\nYes')])).toEqual({
      raised: 0,
      closed: 0
    })
    const [same] = db.listInbox()
    expect(same).toMatchObject({ id: first?.id, body: 'Hi\nYes', dedupeKey: 'reply:w1:2.0' })
    expect(same?.readAt).toBeNull()
    expect(same?.createdAt).toBeGreaterThan(first?.createdAt ?? 0)
    db.markInboxDone(first?.id ?? '', 'reply-skip')
    expect(db.syncInboxKind('hq-waiting-reply', [reply('3.0', 'Also')]).raised).toBe(1)
  })

  it('an open sign-in card says its terminal holds unsent text, in place, and stays open', () => {
    const db = openDb()
    const sync = (inputHeld: boolean) =>
      db.syncInboxKind('claude-auth-stop', [claudeAuthStopBellItem([{ stoppedAt: 5, inputHeld }])])
    sync(false)
    const [first] = db.listInbox()
    expect(sync(true)).toEqual({ raised: 0, closed: 0 })
    const [held] = db.listInbox()
    expect(held?.id).toBe(first?.id)
    expect(held?.body).toContain('unsent text')
    expect(held?.actions.map((action) => action.id)).toContain('continue')
  })

  it('the sign-in card outlives the stopped agents and says, in place, where the work went', () => {
    const db = openDb()
    const name = (id: string | null) => `${id}@example.com`
    const sync = (stops: { stoppedAt: number }[], movedTo?: string) =>
      db.syncInboxKind('claude-auth-stop', [
        claudeAuthStopBellItem(stops, [{ accountId: 'a', at: 5, movedTo }], name)
      ])
    sync([{ stoppedAt: 5 }])
    const [first] = db.listInbox()
    expect(first?.body).toContain('a@example.com')
    expect(sync([], 'b')).toEqual({ raised: 0, closed: 0 })
    const [moved] = db.listInbox()
    expect(moved?.id).toBe(first?.id)
    expect(moved?.body).toContain('a@example.com to b@example.com')
    expect(moved?.body).not.toContain('Not continued')
    sync([{ stoppedAt: 5 }], 'b')
    expect(db.listInbox()[0]?.body).toContain('Not continued yet: 1.')
  })

  it('after "Not now" the sign-in card comes back for a later refusal only', () => {
    const db = openDb()
    const card = createClaudeAuthStopCard({
      isOpen: () => db.listInbox().length > 0,
      accountName: String
    })
    const sync = (stoppedAt: number[]) =>
      db.syncInboxKind(
        'claude-auth-stop',
        card(
          stoppedAt.map((at) => ({ stoppedAt: at })),
          [{ accountId: 'a', at: 5, movedTo: 'b' }]
        )
      )
    sync([5])
    sync([5, 6])
    const [first, ...others] = db.listInbox()
    expect(others).toEqual([])
    db.markInboxDone(first?.id ?? '', 'dismiss')
    sync([6])
    sync([])
    expect(db.listInbox()).toEqual([])
    sync([50])
    expect(db.listInbox()).toHaveLength(1)
    sync([])
    expect(db.listInbox()).toHaveLength(1)
  })

  it('a sign-in card already read is unread again for another account, not for each agent', () => {
    const db = openDb()
    const card = createClaudeAuthStopCard({
      isOpen: () => db.listInbox().length > 0,
      accountName: String
    })
    const sync = (stoppedAt: number[], rejected: { accountId: string; at: number }[]) => {
      const stops = stoppedAt.map((at) => ({ stoppedAt: at }))
      db.syncInboxKind('claude-auth-stop', card(stops, rejected))
      const [open, ...others] = db.listInbox()
      expect(others).toEqual([])
      const unread = open?.readAt === null
      db.markInboxRead(open?.id ?? '')
      return unread
    }
    const a = { accountId: 'a', at: 5 }
    const b = { accountId: 'b', at: 20 }
    expect(sync([5], [a])).toBe(true)
    expect(sync([5, 6], [a])).toBe(false)
    expect(sync([5, 6, 20], [a, b])).toBe(true)
    expect(sync([], [a, b])).toBe(false)
    expect(sync([50], [a, b])).toBe(true)
  })
  it('a read sign-in card is unread again, once, for refusals of no known account', () => {
    const db = openDb()
    const card = createClaudeAuthStopCard({
      isOpen: () => db.listInbox().length > 0,
      accountName: String
    })
    const minute = 60_000
    const known = { stoppedAt: minute }
    const remote = (stoppedAt: number) => ({ stoppedAt, accountUnknown: true as const })
    const sync = (...stops: { stoppedAt: number; accountUnknown?: true }[]) => {
      db.syncInboxKind('claude-auth-stop', card(stops, [{ accountId: 'a', at: minute }]))
      const [open, ...others] = db.listInbox()
      expect(others).toEqual([])
      const unread = open?.readAt === null
      db.markInboxRead(open?.id ?? '')
      return unread
    }
    expect(sync(known)).toBe(true)
    expect(sync(known, { stoppedAt: 9 * minute })).toBe(false)
    const first = [known, remote(10 * minute)]
    expect(sync(...first)).toBe(true)
    expect(sync(...first)).toBe(false)
    const burst = [...first, remote(10 * minute + 1_000), remote(10 * minute + 50_000)]
    expect(sync(...burst)).toBe(false)
    expect(sync(...burst, remote(30 * minute))).toBe(true)
    expect(sync(...burst, remote(30 * minute))).toBe(false)
    const onSubscription = { stoppedAt: 50 * minute, subscriptionId: 'extra' }
    expect(sync(...burst, onSubscription)).toBe(true)
  })
})
