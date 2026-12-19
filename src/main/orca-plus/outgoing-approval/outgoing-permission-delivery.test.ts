import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PulseDb } from '../pulse/pulse-db'
import { NativeTurnRejectedError } from '../waiting-replies/deliver-waiting-reply'
import { answerAgentPermission } from './outgoing-permission-delivery'

vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => null
}))

let db: PulseDb
beforeEach(() => {
  db = new PulseDb(':memory:')
})
afterEach(() => db.close())

const ask = () =>
  db.addDraft({ kind: 'other', body: 'Deploy', target: 'sess-1', source: 'permission' }).record.id

// Why (Codex 19.12, P1): an answer is sent once under one id, its note kept; a refused turn gets a new id.
it('resends the saved answer under one id until the chat takes it, a rejected turn under a new one', async () => {
  const id = ask()
  const sends: [string, string][] = []
  let fail: Error | null = new Error('closed')
  const send = async (_session: string, text: string, operationId: string) => {
    sends.push([text, operationId])
    if (fail) {
      throw fail
    }
  }
  await expect(
    answerAgentPermission({ pulse: db, send }, id, 'approved', 'yes, staging only')
  ).rejects.toThrow('closed')
  fail = new NativeTurnRejectedError('rejected')
  await expect(answerAgentPermission({ pulse: db, send }, id, 'approved', 'yes')).rejects.toThrow()
  await expect(answerAgentPermission({ pulse: db, send }, id, 'rejected', 'no')).rejects.toThrow(
    /not a pending/
  )
  fail = null
  await answerAgentPermission({ pulse: db, send }, id, 'approved', 'yes')
  expect(sends.map(([text]) => text)).toEqual(Array(3).fill('yes, staging only'))
  expect(sends[1][1]).toBe(sends[0][1])
  expect(sends[2][1]).not.toBe(sends[1][1])
  await expect(answerAgentPermission({ pulse: db, send }, id, 'approved', 'yes')).rejects.toThrow(
    /already answered/
  )
  const decision = db.listDecisions({ draftId: id })[0]
  expect(decision?.sentContext?.permissionDelivery).toBe('delivered')
})
