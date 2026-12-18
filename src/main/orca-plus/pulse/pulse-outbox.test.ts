import { afterEach, describe, expect, it } from 'vitest'
import type { OutgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import { PulseDb } from './pulse-db'
import { hqWaitingExpects } from './pulse-outbox'

const open: PulseDb[] = []
let tick = 0
function openDb(): PulseDb {
  let id = 0
  tick = 1_000_000
  const db = new PulseDb(':memory:', { now: () => (tick += 1_000), newId: () => `id-${++id}` })
  open.push(db)
  return db
}
afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

function context(over: Partial<OutgoingSentContext>): OutgoingSentContext {
  return {
    service: 'Slack',
    operation: 'send message',
    targetName: '#hub',
    targetId: 'C0123HUBXY',
    threadTs: '1700000000.000100',
    replyingTo: null,
    chatName: 'Hub chat',
    agentSessionId: 'claude_s1',
    worktreeId: 'wt-1',
    project: 'hub',
    head: null,
    taskId: null,
    taskUrl: null,
    taskName: null,
    ref: null,
    footer: null,
    movedTo: null,
    ...over
  }
}

describe('outbox', () => {
  it('fills the original timestamp when the sending tool reports after registration', () => {
    const db = openDb()
    const sentAt = tick
    tick += 10_000
    const waiting = db.addWaiting({
      direction: 'on-them',
      source: 'clickup',
      sourceRef: 'clickup:DEV-1:A',
      title: 'Export ready?',
      agentSessionId: 'acme'
    })
    for (const id of ['B', 'A']) {
      expect(db.getWaiting(waiting.id)?.sentAt).toBeUndefined()
      db.recordAgentSend({
        key: 'clickup:DEV-1',
        ts: `comment:${id}`,
        at: sentAt,
        text: id,
        link: null,
        title: 'Export ready?',
        project: null,
        sessionId: 'acme',
        call: { sessionId: null, toolUseId: null }
      })
    }
    expect(db.getWaiting(waiting.id)?.sentAt).toBe(sentAt)
    expect(db.getWaitingRecord(waiting.id).sent_text).toBe('A')
    const next = db.addWaiting({
      direction: 'on-them',
      source: 'clickup',
      sourceRef: 'clickup:DEV-1:B',
      title: 'Export ready?',
      agentSessionId: 'acme'
    })
    expect(db.getWaitingRecord(next.id).sent_text).toBe('B')
  })

  it('pairs the named message before recency and keeps equal titles apart across addresses', () => {
    const db = openDb()
    const ann = db.upsertPerson({ name: 'Ann' })
    const question = {
      direction: 'on-them',
      title: 'Export ready?',
      source: 'clickup',
      personId: ann.id,
      agentSessionId: 'acme'
    } as const
    const sentAt = tick
    for (const [task, comment, delay] of [
      ['DEV-1', 'A', 0],
      ['DEV-1', 'B', 2000],
      ['DEV-2', 'C', 2000]
    ] as const) {
      db.recordAgentSend({
        key: `clickup:${task}`,
        ts: `comment:${comment}`,
        at: sentAt + delay,
        text: `Question ${comment}`,
        link: null,
        title: 'Export ready?',
        project: null,
        sessionId: 'acme',
        call: { sessionId: null, toolUseId: null }
      })
    }
    tick += 10_000
    const ambiguous = db.addWaiting({ ...question, sourceRef: 'clickup:DEV-1' })
    expect(db.getWaitingRecord(ambiguous.id)).toMatchObject({ sent_text: null, sent_at: null })
    const unknown = db.addWaiting({ ...question, sourceRef: 'clickup:DEV-1:Z' })
    expect(db.getWaitingRecord(unknown.id).sent_text).toBeNull()
    const first = db.addWaiting({ ...question, sourceRef: 'clickup:DEV-1:A' })
    expect(first.sentAt).toBe(sentAt)
    expect(db.getWaitingRecord(first.id)).toMatchObject({
      sent_text: 'Question A',
      sent_ts: 'comment:A',
      sent_at: sentAt
    })
    expect(
      db.addWaiting({ ...question, sourceRef: 'https://app.clickup.com/t/DEV-1?comment=A' })
    ).toMatchObject({ id: first.id, duplicate: true })
    const second = db.addWaiting({
      ...question,
      sourceRef: 'https://app.clickup.com/t/DEV-1?comment=A&threadedComment=B'
    })
    const third = db.addWaiting({ ...question, sourceRef: 'clickup:DEV-2:C' })
    expect(db.getWaitingRecord(second.id).sent_text).toBe('Question B')
    expect(db.getWaitingRecord(third.id).sent_text).toBe('Question C')
    expect(db.listWaitings()).toHaveLength(5)
    expect(db.getWaiting(second.id)?.sentAt).toBe(sentAt + 2000)
  })

  it('does not spend the outgoing message on the opposite direction or a different service', () => {
    const db = openDb()
    const question = {
      direction: 'on-them',
      source: 'clickup',
      title: 'Export?',
      agentSessionId: 'acme'
    } as const
    db.recordAgentSend({
      key: 'clickup:DEV-1',
      ts: 'comment:A',
      at: tick,
      text: 'Export?',
      link: null,
      title: 'Export?',
      project: null,
      sessionId: 'acme',
      call: { sessionId: null, toolUseId: null }
    })
    const incoming = db.addWaiting({
      ...question,
      direction: 'on-me',
      sourceRef: 'clickup:DEV-1:A'
    })
    const elsewhere = db.addWaiting({ ...question, source: 'slack' })
    expect(db.getWaitingRecord(incoming.id).sent_text).toBeNull()
    expect(db.getWaitingRecord(elsewhere.id).sent_text).toBeNull()
    expect(db.addWaiting(question)).toMatchObject({
      sourceRef: 'clickup:DEV-1:A',
      sentMessageId: 'comment:A'
    })
  })

  it('an approved message joins its thread as the owner’s and the chat’s next waiting takes it', () => {
    const db = openDb()
    const { record } = db.addDraft({
      kind: 'message',
      body: 'Ann, please approve !386',
      source: 'gate'
    })
    const { decision } = db.decideDraft(record.id, 'approved', undefined, context({}))
    const conversations = db.listLedgerConversations()
    expect(conversations).toHaveLength(1)
    expect(conversations[0]).toMatchObject({
      key: 'slack:C0123HUBXY:1700000000.000100',
      messages: 1
    })

    const waiting = db.addWaiting({
      direction: 'on-them',
      title: 'Ann: approve hub !386',
      source: 'slack',
      agentSessionId: 'claude_s1'
    })
    const raw = db.getWaitingRecord(waiting.id)
    expect(raw.sent_at).toBeNull()
    expect(raw).toMatchObject({
      decision_id: decision.id,
      draft_id: record.id,
      sent_text: 'Ann, please approve !386',
      expects: 'approve',
      source_ref: 'slack:C0123HUBXY:1700000000.000100'
    })
  })

  it('a waiting of another chat, or after half an hour, takes nothing', () => {
    const db = openDb()
    const { record } = db.addDraft({ kind: 'message', body: 'x', source: 'gate' })
    db.decideDraft(record.id, 'approved', undefined, context({}))
    const other = db.addWaiting({
      direction: 'on-them',
      title: 'q',
      source: 'slack',
      agentSessionId: 'claude_s2'
    })
    expect(db.getWaitingRecord(other.id).decision_id).toBeNull()
    tick += 31 * 60_000
    const late = db.addWaiting({
      direction: 'on-them',
      title: 'q2',
      source: 'slack',
      agentSessionId: 'claude_s1',
      allowDuplicate: true
    })
    expect(db.getWaitingRecord(late.id).decision_id).toBeNull()
  })

  it('a rejected draft records nothing', () => {
    const db = openDb()
    const { record } = db.addDraft({ kind: 'message', body: 'x', source: 'gate' })
    db.decideDraft(record.id, 'rejected', undefined, context({}))
    expect(db.listLedgerConversations()).toEqual([])
  })

  it('reads what a waiting waits for from its words', () => {
    expect(hqWaitingExpects('Апрув hub !386')).toBe('approve')
    expect(hqWaitingExpects('Влить hub !381')).toBe('merge')
    expect(hqWaitingExpects('Ключи из функций Zoho в Connections')).toBe('access')
    expect(hqWaitingExpects('Полный список клиентов')).toBe('data')
    expect(hqWaitingExpects('Что решили по DEV-1?')).toBe('answer')
  })
})
