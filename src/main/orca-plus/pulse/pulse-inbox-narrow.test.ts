// Custom build (pulse-main-stalls): the main thread's frequent inbox reads stay narrow.
import { afterEach, describe, expect, it } from 'vitest'
import { PulseDb } from './pulse-db'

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

describe('listInbox narrow reads', () => {
  it('pressed returns only items closed with a button', () => {
    const db = openDb()
    const pressed = db.addInboxItem({ kind: 'hq-intake', title: 'a' }).record
    const closedQuietly = db.addInboxItem({ kind: 'agent-finished', title: 'b' }).record
    db.addInboxItem({ kind: 'hq-intake', title: 'open' })
    db.markInboxDone(pressed.id, 'Send')
    db.markInboxDone(closedQuietly.id)
    expect(db.listInbox({ includeDone: true, since: 0, pressed: true }).map((i) => i.id)).toEqual([
      pressed.id
    ])
  })

  it('listInbox skips closed agent-finished unless the read names a kind', () => {
    const db = openDb()
    const closedFinished = db.addInboxItem({ kind: 'agent-finished', title: 'done chat' }).record
    db.markInboxDone(closedFinished.id)
    const openFinished = db.addInboxItem({ kind: 'agent-finished', title: 'open chat' }).record
    const closedIntake = db.addInboxItem({ kind: 'hq-intake', title: 'answered' }).record
    db.markInboxDone(closedIntake.id, 'Send')
    expect(new Set(db.listInbox({ includeDone: true }).map((i) => i.id))).toEqual(
      new Set([openFinished.id, closedIntake.id])
    )
    expect(
      new Set(db.listInbox({ includeDone: true, kind: 'agent-finished' }).map((i) => i.id))
    ).toEqual(new Set([openFinished.id, closedFinished.id]))
    expect(db.getInboxItem(closedFinished.id)?.id).toBe(closedFinished.id)
  })

  it('drafts touching: given ids, plus pending and recently changed with updatedSince', () => {
    const db = openDb()
    const old = db.addDraft({ kind: 'message', body: 'old', source: 'test' }).record
    db.decideDraft(old.id, 'rejected')
    const named = db.addDraft({ kind: 'message', body: 'named', source: 'test' }).record
    db.decideDraft(named.id, 'rejected')
    const cutoff = 1_000_000
    const pending = db.addDraft({ kind: 'message', body: 'pending', source: 'test' }).record
    expect(db.listDraftsTouching([named.id]).map((d) => d.id)).toEqual([named.id])
    expect(new Set(db.listDraftsTouching([named.id], cutoff).map((d) => d.id))).toEqual(
      new Set([named.id, pending.id])
    )
  })

  it('kinds keeps other kinds out', () => {
    const db = openDb()
    db.addInboxItem({ kind: 'agent-finished', title: 'x' })
    const intake = db.addInboxItem({ kind: 'hq-intake', title: 'y' }).record
    expect(
      db
        .listInbox({ includeDone: true, since: 0, kinds: ['hq-intake', 'slack-request'] })
        .map((i) => i.id)
    ).toEqual([intake.id])
  })

  it('sets a WAL size limit', () => {
    const db = openDb()
    expect(
      (
        db as unknown as { core: { db: { pragma: (s: string, o: object) => unknown } } }
      ).core.db.pragma('journal_size_limit', { simple: true })
    ).toBe(67108864)
  })
})
