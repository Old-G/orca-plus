import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqJournalEntry } from '../../../shared/hq-journal'
import type { WordsStanding } from '../../hq-journal/hq-owner-words-attempt'
import { permissionJournal } from '../../hq-journal/hq-journal-permission'
import { PulseDb } from '../pulse/pulse-db'
import {
  sendLapsed,
  setSendCondition
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-condition'
import type { PhoneDecision } from '../pulse/pulse-decisions'
import { guardAnswer, guardSavedAnswers, phoneMayAnswer } from './permission-phone'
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
let standing: WordsStanding
/** Whether the chat's queue still has the answer to give back. */
let inQueue: boolean
/** The Mac's paired phones; null: not read. */
let phones: string[] | null
let settled: boolean

beforeEach(() => {
  db = new PulseDb(':memory:')
  sends = []
  refusal = null
  states = []
  withdrawn = []
  standing = 'unknown'
  inQueue = true
  phones = ['phone', 'tablet']
  settled = true
})
afterEach(() => db.close())

const pairings = () =>
  ({
    getDeviceRegistry: () =>
      phones && {
        listDevices: () =>
          phones?.map((deviceId) => ({ deviceId, pairedAt: 1, scope: 'mobile', lastSeenAt: 1 }))
      },
    pairedDevicesSettled: () => settled
  }) as unknown as ReturnType<Parameters<typeof phoneMayAnswer>[1]>
const phoneMay = () => phoneMayAnswer(() => db, pairings)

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
      return inQueue
    },
    standing: async () => standing,
    onlyWhile: guardAnswer,
    phoneMay: phoneMay(),
    deciding: () => false,
    wait: () => new Promise((resolve) => setImmediate(resolve))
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

describe('an answer given on a phone', () => {
  const YES = 'Approved by owner'
  const proof = (id: string, deviceId = 'phone'): PhoneDecision => {
    const expected = db.getDraft(id)
    const grant = db.boardGrant(deviceId, 1, true)
    if (!expected || !grant) {
      throw new Error('no draft or grant')
    }
    return { deviceId, pairedAt: 1, grant, expected }
  }
  const unpair = (): void => {
    phones = ['tablet']
  }
  const idOf = (id: string): string => contextOf(id)?.permissionDeliveryId ?? ''

  /** Pressed on the phone, and the busy chat keeps it in its queue. */
  async function queued(): Promise<{
    id: string
    one: PermissionCourier
    settles: (state: PermissionTurnState) => void
  }> {
    const id = ask()
    const one = courier()
    const busy = later<PermissionTurnState>()
    refusal = new NativeTurnQueuedError('queued')
    states = [busy.promise]
    one.answer(id, 'approved', YES, proof(id))
    await vi.waitFor(() => expect(sends).toHaveLength(1))
    return { id, one, settles: busy.resolve }
  }

  it('reaches the chat while the phone is paired', async () => {
    const { id, settles } = await queued()
    expect(sendLapsed(idOf(id))).toBe(false)
    settles('accepted')
    await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
    expect(contextOf(id)?.permissionPhone).toBeUndefined()
    expect(asking(id)).toEqual([])
  })

  it('unpaired while it waits in the queue: the chat does not get it, and the card says why', async () => {
    const { id, settles } = await queued()
    const first = idOf(id)
    unpair()
    expect(sendLapsed(first)).toBe(true)
    settles('waiting')
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
    expect(withdrawn).toEqual([first])
    expect(sends).toHaveLength(1)
    expect(db.getDraft(id)?.status).toBe('approved')
    const [card] = asking(id)
    expect(card?.source).toBe('agent-permission-resend')
    expect(card?.body).toMatch(
      /decision is saved.*did not get it.\n\nAnswer from the phone:\nApproved by owner\n\nDeploy$/s
    )
  })

  it('the switch turned off, and on again, does not let the earlier answer go', async () => {
    const { id, settles } = await queued()
    const first = idOf(id)
    db.boardGrant('phone', 1, false)
    expect(sendLapsed(first)).toBe(true)
    db.boardGrant('phone', 1, true)
    expect(sendLapsed(first)).toBe(true)
    settles('waiting')
    await vi.waitFor(() => expect(contextOf(id)?.permissionStopped).toBe('phone'))
    expect(sends).toHaveLength(1)
  })

  it('unpaired before it goes at all: nothing is sent', async () => {
    const id = ask()
    const pressed = proof(id)
    unpair()
    courier().answer(id, 'approved', YES, pressed)
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
    expect(sends).toEqual([])
    expect(contextOf(id)?.permissionStopped).toBe('phone')
  })

  it('unpaired too late: a chat that took the answer has it, and the card asks nothing', async () => {
    const { id, settles } = await queued()
    unpair()
    inQueue = false
    standing = 'accepted'
    settles('unknown')
    await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
    expect(asking(id)).toEqual([])
  })

  it('an unknown end never reads as «did not get it», and keeps its id and its guard', async () => {
    const { id, settles } = await queued()
    const first = idOf(id)
    unpair()
    inQueue = false
    settles('unknown')
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
    const body = asking(id)[0]?.body
    expect(body).toMatch(/may already have the decision/)
    expect(body).not.toMatch(/did not get it/)
    expect(idOf(id)).toBe(first)
    expect(sendLapsed(first)).toBe(true)
  })

  it('Send again on the Mac goes at the first press, whatever became of the phone', async () => {
    const { id, one, settles } = await queued()
    const first = idOf(id)
    // The chat never said; the card came back, and only then was the phone unpaired.
    states = [Promise.resolve('unknown' as const)]
    settles('unknown')
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
    unpair()
    standing = 'none'
    refusal = null
    const before = sends.length
    one.answer(id, 'again', '')
    await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
    expect(sends).toHaveLength(before + 1)
    expect(sends.at(-1)?.[0]).toBe(YES)
    expect(sends.at(-1)?.[1]).not.toBe(first)
  })

  it('Send again on the Mac goes after the unpaired phone stopped the first one', async () => {
    const { id, one, settles } = await queued()
    unpair()
    settles('waiting')
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
    refusal = null
    one.answer(id, 'again', '')
    await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
    expect(contextOf(id)).not.toHaveProperty('permissionStopped')
    expect(sends.map(([text]) => text)).toEqual([YES, YES])
  })

  it('Send again from a phone unpaired since does not go', async () => {
    const id = ask()
    const one = courier()
    refusal = new NativeTurnRejectedError('rejected')
    states = ['rejected']
    one.answer(id, 'approved', YES)
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
    const pressed = proof(id)
    unpair()
    refusal = null
    one.answer(id, 'again', '', pressed)
    await vi.waitFor(() => expect(contextOf(id)?.permissionFailures).toBe(2))
    expect(sends).toHaveLength(1)
    expect(delivery(id)).toBe('failed')
  })

  it('the same answer pressed on the Mac meanwhile carries it, also after a restart', async () => {
    const { id, one, settles } = await queued()
    one.answer(id, 'approved', YES)
    unpair()
    expect(sendLapsed(idOf(id))).toBe(false)
    setSendCondition(idOf(id), null)
    guardSavedAnswers(db, phoneMay())
    expect(sendLapsed(idOf(id))).toBe(false)
    settles('accepted')
    await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
  })

  it('pressed on the Mac in other words, it still depends on the phone', async () => {
    const id = ask()
    const one = courier()
    const busy = later<PermissionTurnState>()
    refusal = new NativeTurnQueuedError('queued')
    states = [busy.promise]
    const noted = `${YES}\nOwner's note: on production too`
    one.answer(id, 'approved', noted, proof(id))
    await vi.waitFor(() => expect(sends).toHaveLength(1))
    expect(() => one.answer(id, 'approved', YES)).toThrow(/from a phone in other words/)
    unpair()
    expect(sendLapsed(idOf(id))).toBe(true)
    busy.resolve('waiting')
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
    // Send again repeats the phone's words, so its card shows them.
    expect(asking(id)[0]?.body).toContain('on production too')
    expect(() => one.answer(id, 'approved', YES)).toThrow(/from a phone in other words/)
    expect(sends).toHaveLength(1)
  })

  it('before the server is up, a saved answer waits', async () => {
    const { id } = await queued()
    guardSavedAnswers(
      db,
      phoneMayAnswer(
        () => db,
        () => null
      )
    )
    expect(() => sendLapsed(idOf(id))).toThrow(/not read yet/)
  })

  it('a restart keeps the guard, with no courier to help: `orca serve` has none', async () => {
    const { id } = await queued()
    setSendCondition(idOf(id), null)
    expect(guardSavedAnswers(db, phoneMay())).toBe(1)
    expect(sendLapsed(idOf(id))).toBe(false)
    unpair()
    expect(sendLapsed(idOf(id))).toBe(true)
  })

  it('after a restart it waits for the paired phones, and comes back when they cannot be read', async () => {
    const { id } = await queued()
    phones = null
    settled = false
    const before = sends.length
    courier().resume()
    guardSavedAnswers(db, phoneMay())
    expect(() => sendLapsed(idOf(id))).toThrow(/not read yet/)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect([sends.length, delivery(id)]).toEqual([before, 'pending'])
    settled = true
    await vi.waitFor(() => expect(delivery(id)).toBe('failed'))
    expect(sends).toHaveLength(before)
  })

  it("the Mac's own answer waits for no phone list and has no guard", async () => {
    phones = null
    settled = false
    const id = ask()
    courier().answer(id, 'approved', YES)
    await vi.waitFor(() => expect(delivery(id)).toBe('delivered'))
    expect(contextOf(id)?.permissionPhone).toBeUndefined()
  })
})
