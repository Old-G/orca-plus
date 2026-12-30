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
  // An agent still taking the message: one that took it and began no turn is idle again.
  let gone: (error: Error) => void = () => {}
  rig.adapter.dispatch.mockReturnValueOnce(new Promise((_, reject) => (gone = reject)))
  await rig.host.send(REST_TEST_CALLER, restTestSend('secret words'))
  await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledOnce(), WAIT)
  expect(workSlots.busy()).toBe(1)
  const closed = rig.host.close(SESSION, 'user-close')
  gone(new Error('the agent exited'))
  await closed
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
