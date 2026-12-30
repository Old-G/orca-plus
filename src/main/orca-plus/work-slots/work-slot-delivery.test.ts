// The delivery loop of a real host reports what it grants, and a broken counter never stops a send.
import { afterEach, expect, it, vi } from 'vitest'
import {
  createRestTestRig,
  REST_TEST_CALLER,
  restTestSend,
  type RestTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import {
  hostTestAttachParams,
  HOST_TEST_SESSION as SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../shared/agent-session/agent-session-wire'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { noteOwnerOpening } from './owner-openings'
import { awakeClock, createWorkSlots } from './work-slots'
import type { WorkSlotRecord } from './work-slot-counter'

const WAIT = { timeout: 10_000 }

let rig: RestTestRig | undefined
let stop: (() => void) | undefined
afterEach(async () => {
  stop?.()
  await rig?.dispose()
  rig = undefined
})

async function chat(record: (entry: WorkSlotRecord) => void) {
  const workSlots = createWorkSlots({ record, automationChat: () => false })
  rig = await createRestTestRig({ workSlots: workSlots.delivery })
  stop = workSlots.watch(rig.host)
  await rig.host.attach(REST_TEST_CALLER, hostTestAttachParams(null))
  return { rig, workSlots }
}

it('counts a sent message once and gives the slot back when the chat closes', async () => {
  const log: WorkSlotRecord[] = []
  const { rig, workSlots } = await chat((entry) => log.push(entry))
  await rig.host.send(REST_TEST_CALLER, restTestSend('secret words'))
  await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledOnce(), WAIT)
  expect(workSlots.busy()).toBe(1)
  await rig.host.close(SESSION, 'user-close')
  await vi.waitFor(() => expect(workSlots.busy()).toBe(0), WAIT)
  expect(log.filter((r) => r.event === 'busy')).toHaveLength(1)
  expect(JSON.stringify(log)).not.toContain('secret')
})

it('gives the slot back after a start that failed', async () => {
  const log: WorkSlotRecord[] = []
  const { rig, workSlots } = await chat((entry) => log.push(entry))
  rig.adapter.acquire.mockRejectedValue(new Error('no agent'))
  await rig.host.send(REST_TEST_CALLER, restTestSend('hello'))
  await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalled(), WAIT)
  await vi.waitFor(() => expect(log.map((r) => r.event)).toContain('free'), WAIT)
  expect(workSlots.busy()).toBe(0)
})

it('counts a working row only while a live process vouches for it', () => {
  const workSlots = createWorkSlots({ record: () => {}, automationChat: () => false })
  let emit: (event: AgentSessionStatusEvent) => void = () => {}
  stop = workSlots.watch({
    subscribeStatus: (subscriber) => {
      emit = subscriber.emit
      return () => {}
    }
  })
  const row = (fields: Partial<AgentSessionStatusSummary>) =>
    emit({
      type: 'status',
      session: {
        sessionId: SESSION,
        workspaceId: 'w',
        agent: 'claude',
        status: 'working',
        latestPrompt: '',
        updatedAt: 0,
        ...fields
      } as AgentSessionStatusSummary
    })
  row({}) // The saved row of a closed chat.
  expect(workSlots.busy()).toBe(0)
  row({ hostExecutionOwned: true })
  expect(workSlots.busy()).toBe(1)
  row({ hostExecutionOwned: true, status: 'attention' }) // An open question.
  expect(workSlots.busy()).toBe(0)
  row({ hostExecutionOwned: true })
  emit({ type: 'removed', sessionIds: [SESSION] })
  expect(workSlots.busy()).toBe(0)
})

it('delivers when the counter throws', async () => {
  const { rig } = await chat(() => {
    throw new Error('disk')
  })
  await rig.host.send(REST_TEST_CALLER, restTestSend('hello'))
  await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledOnce(), WAIT)
})

it('does not count the time the computer slept', () => {
  let raw = 0
  const now = awakeClock(() => raw)
  raw = 20_000
  expect(now()).toBe(20_000)
  raw += 8 * 60 * 60_000
  expect(now()).toBe(80_000)
})

/** Whether a chat would queue behind eight busy ones for this message. */
function queues(
  sessionId: string,
  origin: 'client' | 'host',
  fields: Partial<AgentJournalMessageItem>
): boolean {
  const log: WorkSlotRecord[] = []
  const { delivery } = createWorkSlots({
    record: (entry) => log.push(entry),
    automationChat: () => false
  })
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'do it' }],
    ...fields
  }
  for (let n = 0; n < 8; n++) {
    delivery.granted(`busy-${n}`, { origin: 'host' }, body)
  }
  delivery.granted(sessionId, { origin }, body)
  return log.some((r) => r.event === 'queue')
}

it('only a message the person wrote goes past the queue, whatever origin its send has', () => {
  // The person's own: typed in the window or on their phone, also when it waited behind a turn.
  expect(queues('typed', 'client', { typedBy: { by: 'host' } })).toBe(false)
  expect(queues('from-queue', 'host', { typedBy: { by: 'host' } })).toBe(false)
  expect(queues('phone', 'host', { typedBy: { by: 'device', deviceId: 'd' } })).toBe(false)
  // A chat opened together with its text has no stamp on it: the call that opened it says whose it is.
  noteOwnerOpening('opened', () => ({ by: 'host' }))
  expect(queues('opened', 'client', {})).toBe(false)

  noteOwnerOpening('launched', () => ({ by: 'agent' }))
  expect(queues('launched', 'client', {})).toBe(true)
  noteOwnerOpening('by-teammate', () => ({ by: 'device', deviceId: 'd', own: false }))
  expect(queues('by-teammate', 'client', {})).toBe(true)
  expect(queues('unknown', 'client', {})).toBe(true)
  expect(queues('agent-cli', 'client', { typedBy: { by: 'agent' } })).toBe(true)
  expect(
    queues('teammate', 'client', { typedBy: { by: 'device', deviceId: 'd', own: false } })
  ).toBe(true)
  expect(queues('orca', 'host', {})).toBe(true)
})

it('hands the counter the message itself, with who typed it', async () => {
  const granted = vi.fn()
  rig = await createRestTestRig({ workSlots: { granted, parked: () => {} } })
  await rig.host.attach(REST_TEST_CALLER, hostTestAttachParams(null))
  const sent = restTestSend('hello')
  await rig.host.send(REST_TEST_CALLER, {
    ...sent,
    body: { ...sent.body, typedBy: { by: 'host' } }
  })
  await vi.waitFor(() => expect(granted).toHaveBeenCalled(), WAIT)
  expect(granted.mock.calls[0]?.[2]).toMatchObject({ typedBy: { by: 'host' } })
})
