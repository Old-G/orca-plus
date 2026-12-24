import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqJournalEntry } from '../../../shared/hq-journal'
import { permissionJournal } from '../../hq-journal/hq-journal-permission'
import { PulseDb } from '../pulse/pulse-db'
import {
  NativeTurnQueuedError,
  NativeTurnRejectedError
} from '../waiting-replies/deliver-waiting-reply'
import {
  createPermissionCourier,
  type PermissionCourier,
  type PermissionTurnState
} from './outgoing-permission-delivery'

vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => null
}))

const place = () => ({ room: 'acme', project: 'acme', hq: false, firm: true })

let db: PulseDb
/** Each send the chat was given: its text and operation id. */
let sends: [string, string][]
/** What a send meets; null: the chat takes it. */
let refusal: Error | null
let states: (PermissionTurnState | Promise<PermissionTurnState>)[]
let withdrawn: string[]

beforeEach(() => {
  db = new PulseDb(':memory:')
  sends = []
  refusal = null
  states = []
  withdrawn = []
})
afterEach(() => db.close())

const courier = (): PermissionCourier =>
  createPermissionCourier({
    pulse: () => db,
    send: async (_session, text, operationId) => {
      sends.push([text, operationId])
      if (refusal) {
        throw refusal
      }
    },
    state: async () => (await states.shift()) ?? 'unknown',
    withdraw: async (_session, operationId) => {
      withdrawn.push(operationId)
      return true
    },
    deciding: () => false,
    wait: async () => undefined
  })

const ask = () =>
  db.addDraft({ kind: 'other', body: 'Deploy', target: 'sess-1', source: 'permission' }).record.id
const contextOf = (id: string) => db.listDecisions({ draftId: id })[0]?.sentContext
const delivery = (id: string) => contextOf(id)?.permissionDelivery

/** One journal pass over the draft, then the rows that still ask the owner. */
function asking(id: string): HqJournalEntry[] {
  const draft = db.getDraft(id)
  if (!draft) {
    throw new Error('no draft')
  }
  db.recordJournal(permissionJournal(draft, place, db.listDecisions({ draftId: id })[0] ?? null))
  return db.listJournal({ kind: 'approve.request' }).filter((entry) => entry.status === 'open')
}

function later<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

it('an approved permission card asks nothing while its chat is busy', async () => {
  const id = ask()
  expect(asking(id)).toHaveLength(1)
  const busy = later<PermissionTurnState>()
  refusal = new NativeTurnQueuedError('queued')
  states = [busy.promise]
  courier().answer(id, 'approved', 'yes')
  await vi.waitFor(() => expect(sends).toHaveLength(1))
  expect(delivery(id)).toBe('pending')
  expect(asking(id)).toEqual([])
  expect(db.listJournal({ kind: 'approve.request' })[0]?.source).toBe('agent-permission-sending')
  busy.resolve('accepted')
  await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
  expect(asking(id)).toEqual([])
  expect(db.listJournal({ kind: 'approve.request' })[0]?.source).toBe('agent-permission')
})

it('a queued permission answer settles without a second press', async () => {
  const id = ask()
  refusal = new NativeTurnQueuedError('queued')
  states = ['waiting', 'waiting', 'accepted']
  courier().answer(id, 'approved', 'yes, staging only')
  await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
  expect(sends.map(([text]) => text)).toEqual(['yes, staging only'])
})

it('a refused answer asks the owner to send it again, never to decide again', async () => {
  const id = ask()
  const one = courier()
  refusal = new NativeTurnRejectedError('rejected')
  states = ['rejected']
  one.answer(id, 'approved', 'yes, staging only')
  await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
  expect(asking(id).map((entry) => entry.source)).toEqual(['agent-permission-resend'])
  expect(() => one.answer(id, 'rejected', 'no')).toThrow(/already decided/)

  // A second failure comes back too: a settled journal row never reopens.
  states = ['rejected']
  one.answer(id, 'again', '')
  expect(asking(id)).toEqual([])
  await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
  expect(asking(id)).toHaveLength(1)

  refusal = null
  one.answer(id, 'again', '')
  await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
  expect(asking(id)).toEqual([])
  expect(sends.map(([text]) => text)).toEqual(Array(3).fill('yes, staging only'))
  // The refused id only replays its refusal, so each resend has its own.
  expect(new Set(sends.map(([, operationId]) => operationId)).size).toBe(3)
  expect(() => one.answer(id, 'approved', 'yes')).toThrow(/already/)
})

it('two quick failures between journal passes leave one card, and none once delivered', async () => {
  const id = ask()
  const one = courier()
  refusal = new NativeTurnRejectedError('rejected')
  states = ['rejected', 'rejected']
  one.answer(id, 'approved', 'yes')
  await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
  expect(asking(id)).toHaveLength(1)
  one.answer(id, 'again', '')
  await vi.waitFor(() => expect(contextOf(id)?.permissionFailures).toBe(2))
  expect(asking(id)).toHaveLength(1)
  refusal = null
  one.answer(id, 'again', '')
  await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
  expect(asking(id)).toEqual([])
})

it('an answer the chat may have keeps one id through every retry', async () => {
  const id = ask()
  const one = courier()
  refusal = new Error('closed')
  one.answer(id, 'approved', 'yes')
  one.answer(id, 'approved', 'yes')
  await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
  refusal = null
  one.answer(id, 'again', '')
  await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
  expect(new Set(sends.map(([, operationId]) => operationId)).size).toBe(1)
})

it("an answer held in the chat's queue leaves it before a new copy goes", async () => {
  const id = ask()
  const one = courier()
  refusal = new NativeTurnQueuedError('queued')
  states = ['held']
  one.answer(id, 'approved', 'yes')
  await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
  expect(withdrawn).toEqual([])
  states = ['held', 'accepted']
  one.answer(id, 'again', '')
  await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
  expect(withdrawn).toEqual([sends[0][1]])
  expect(sends[1][1]).toBe(sends[0][1])
  expect(sends[2][1]).not.toBe(sends[0][1])
})

it('a restart in the middle of the delivery carries the saved answer on under its id', async () => {
  const id = ask()
  refusal = new NativeTurnQueuedError('queued')
  states = [later<PermissionTurnState>().promise]
  courier().answer(id, 'rejected', 'no, not today')
  await vi.waitFor(() => expect(sends).toHaveLength(1))
  // The new process: the chat is not back at once, then takes the replayed answer.
  states = ['unknown', 'accepted']
  courier().resume()
  await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
  expect(sends).toEqual([sends[0], sends[0], sends[0]])
  expect(sends[0][0]).toBe('no, not today')
})
