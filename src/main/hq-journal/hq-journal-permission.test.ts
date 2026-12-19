import { describe, expect, it } from 'vitest'
import { draftJournal } from './hq-journal-adapters'
import type { PulseDecision, PulseDraft } from '../../shared/pulse-types'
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

// Why (Codex 19.12, P1): a decision the asking chat never got keeps its buttons, so the owner can resend it.
describe('a permission decision not yet delivered', () => {
  const decided = (permissionDelivery: 'pending' | 'delivered') =>
    ({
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
      sentContext: readOutgoingSentContext({ agentSessionId: 'sess-1', permissionDelivery })
    }) as PulseDecision

  it('stays open until the chat takes it', () => {
    const asked = draft({ source: 'permission', target: 'sess-1', status: 'approved' })
    expect(draftJournal(asked, place, decided('pending')).status).toBe('open')
    expect(draftJournal(asked, place, decided('delivered')).status).toBe('done')
    expect(draftJournal(asked, place, null).status).toBe('done')
  })

  it('keeps the delivery state through the stored JSON', () => {
    expect(
      readOutgoingSentContext(JSON.parse(JSON.stringify(decided('pending').sentContext)))
        ?.permissionDelivery
    ).toBe('pending')
  })
})
