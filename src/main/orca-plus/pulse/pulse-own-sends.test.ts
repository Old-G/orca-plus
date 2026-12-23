import { afterEach, expect, it } from 'vitest'
import { PulseDb } from './pulse-db'

let db: PulseDb
afterEach(() => db.close())

it('knows an approved ClickUp comment before and after its send is recorded, and no unapproved one', () => {
  db = new PulseDb(':memory:')
  const { record } = db.addDraft({
    kind: 'clickup-comment',
    target: 'DEV-1',
    title: 'ClickUp',
    body: 'Totals **checked**',
    source: 'outgoing-gate',
    sourceRef: null,
    fingerprint: 'gate:s1:t1'
  })
  db.decideDraft(record.id, 'approved')
  const at = Date.now()
  const ours = (id: string, text: string): boolean =>
    db.router.ourSend({
      channel: 'clickup',
      ts: `comment:${id}`,
      at,
      text,
      targets: ['task1', 'DEV-1']
    })
  const sent = (id: string, text: string, toolUseId: string): void => {
    db.recordAgentSend({
      key: 'clickup:task1',
      ts: `comment:${id}`,
      at,
      text,
      link: null,
      title: 'Export',
      project: null,
      sessionId: 'chat-1',
      call: { sessionId: 's1', toolUseId }
    })
  }
  expect(ours('1', 'Totals checked')).toBe(true)
  sent('1', 'Totals **checked**', 't1')
  expect(ours('1', 'Totals checked')).toBe(true)
  sent('2', 'Deployed', 't2')
  expect(ours('2', 'Deployed')).toBe(false)
})
