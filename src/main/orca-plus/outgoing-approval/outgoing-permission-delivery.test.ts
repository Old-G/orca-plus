import { afterEach, beforeEach, expect, it } from 'vitest'
import { PulseDb } from '../pulse/pulse-db'
import { markPermissionDelivered, settleAgentDraft } from './outgoing-permission-delivery'

let db: PulseDb
beforeEach(() => {
  db = new PulseDb(':memory:')
})
afterEach(() => db.close())

// Why (Codex 19.12, P1): an answer the asking chat never got must stay resendable, never flip, never repeat.
it('keeps a permission answer resendable until delivered, and refuses a different one', () => {
  const { record } = db.addDraft({
    kind: 'other',
    body: 'Deploy',
    target: 'sess-1',
    source: 'permission'
  })
  settleAgentDraft(db, record.id, 'approved')
  expect(() => settleAgentDraft(db, record.id, 'approved')).not.toThrow()
  expect(() => settleAgentDraft(db, record.id, 'rejected')).toThrow(/not a pending/)
  markPermissionDelivered(db, record.id)
  expect(() => settleAgentDraft(db, record.id, 'approved')).toThrow(/already answered/)
  const decision = db.listDecisions({ kind: 'approval' }).find((d) => d.draftId === record.id)
  expect(decision?.sentContext).toMatchObject({
    agentSessionId: 'sess-1',
    permissionDelivery: 'delivered'
  })
})
