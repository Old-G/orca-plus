import { describe, expect, it } from 'vitest'
import { draftJournal } from './hq-journal-adapters'
import { permissionJournal } from './hq-journal-permission'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { PulseDecision, PulseDraft } from '../../shared/pulse-types'
import { pulsePermissionAnswer } from '../../shared/pulse-permission'
import { readOutgoingSentContext } from '../../shared/outgoing-approval/outgoing-sent-context'

const place = () => ({ room: 'orca-custom', project: 'orca-custom', hq: false, firm: true })

const draft = (over: Partial<PulseDraft>): PulseDraft => ({
  id: 'd1',
  kind: 'other',
  target: null,
  title: 'Deploy flowbridge',
  body: 'Run the deploy; undo: redeploy the last tag',
  project: null,
  personId: null,
  source: 'agent',
  sourceRef: null,
  fingerprint: null,
  status: 'pending',
  createdAt: 1,
  updatedAt: 1,
  call: null,
  ...over
})

// Why: the card offers Approve / Reject (not «Send via HQ», which opened a new chat) only for these, and
// the answer reaches the asking chat only through the journal's sessionId.
describe('agent permission drafts in the journal', () => {
  it('a --kind permission draft is a permission card answering its own chat', () => {
    const entry = draftJournal(draft({ source: 'permission', target: 'sess-1' }), place, null)
    expect(entry.source).toBe('agent-permission')
    expect(entry.sessionId).toBe('sess-1')
    expect(entry.title).toBe('Permission: Deploy flowbridge')
  })

  it('an older --kind other draft with no addressee is a permission card too', () => {
    const entry = draftJournal(draft({}), place, null)
    expect(entry.source).toBe('agent-permission')
    expect(entry.sessionId).toBeNull()
  })

  it('a message to a person stays an ordinary approve card', () => {
    const entry = draftJournal(draft({ kind: 'message', target: 'C123' }), place, null)
    expect(entry.source).toBe('approve-gate')
    expect(entry.title).toBe('Approve: Deploy flowbridge')
    const other = draftJournal(draft({ target: 'clickup list 9' }), place, null)
    expect(other.source).toBe('approve-gate')
  })
})

describe('a permission decision not yet delivered', () => {
  const decided = (context: Record<string, unknown>): PulseDecision => ({
    id: 'x1',
    kind: 'approval',
    title: 't',
    body: null,
    outcome: 'approved',
    project: null,
    personId: null,
    draftId: 'd1',
    source: 'owner',
    decidedAt: 2,
    mirroredPath: null,
    sentContext: readOutgoingSentContext(
      JSON.parse(JSON.stringify({ agentSessionId: 'sess-1', ...context }))
    )
  })
  const asked = draft({ source: 'permission', target: 'sess-1', status: 'approved' })
  const rows = (context: Record<string, unknown>) =>
    permissionJournal(asked, place, decided(context)).map((row) => [row.status, row.source])

  // Why: Orca+ carries a saved answer itself; only one the chat did not take needs the owner again.
  it('asks the owner only when the chat did not take the answer', () => {
    expect(rows({ permissionDelivery: 'pending' })).toEqual([['done', 'agent-permission-sending']])
    expect(rows({ permissionDelivery: 'delivered' })).toEqual([['done', 'agent-permission']])
    expect(rows({ permissionDelivery: 'failed', permissionFailures: 1 })).toEqual([
      ['done', 'agent-permission'],
      ['open', 'agent-permission-resend']
    ])
    expect(rows({ permissionDelivery: 'pending', permissionFailures: 1 })).toEqual([
      ['done', 'agent-permission'],
      ['done', 'agent-permission-sending']
    ])
  })

  it('a phone’s note is on the owner’s card, and agents never read it, sent again or not', () => {
    const db = new PulseDb(':memory:')
    const record = (context: Record<string, unknown>) =>
      db.recordJournal(permissionJournal(asked, place, decided(context)))
    const failed = {
      permissionFailures: 1,
      permissionNote: 'only staging',
      permissionStopped: 'phone'
    }
    for (const permissionDelivery of ['failed', 'pending']) {
      record({ ...failed, permissionDelivery })
      expect(JSON.stringify(db.listJournal({}))).toContain('only staging')
      expect(db.listJournal({ withoutUnsentWords: true })).toMatchObject([
        { title: 'Permission: Deploy flowbridge', body: asked.body }
      ])
    }
    db.close()
  })
})

it('a note after the decision does not say it is not decided yet', () => {
  expect(pulsePermissionAnswer('note', 'Permission: Deploy', 'use staging')).toContain(
    'not decided yet'
  )
  const after = pulsePermissionAnswer('note', 'Permission: Deploy', 'use staging', true)
  expect(after).not.toContain('not decided yet')
  expect(after).toContain('use staging')
})
