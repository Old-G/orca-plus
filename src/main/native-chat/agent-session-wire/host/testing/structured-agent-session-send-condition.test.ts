import { afterEach, expect, it } from 'vitest'
import {
  setSendCondition,
  tookNoMessage
} from '../../delivery/structured-agent-session-send-condition'
import { batchRequest, openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'

// Custom build (phone-admit): Codex 29.12 — a phone unpaired while its text waited still had it delivered.

let rig: QueuedMessageTestRig | undefined
let conditioned: string[] = []
afterEach(async () => {
  conditioned.forEach((id) => setSendCondition(id, null))
  conditioned = []
  await rig?.dispose()
  rig = undefined
})

const only = (id: string, holds: () => boolean): void => {
  conditioned.push(id)
  setSendCondition(id, holds)
}
const dispatched = (): string[] => rig!.dispatch.mock.calls.map(([call]) => call.clientMessageId)

it.each([
  { paired: false, state: 'rejected', times: 0 },
  { paired: true, state: 'pending', times: 1 }
])(
  'a first text whose chat was starting, phone paired: $paired',
  async ({ paired, state, times }) => {
    rig = await createQueuedMessageTestRig({ starting: true })
    let holds = true
    const { id, result } = rig.send('from the phone')
    only(id, () => holds)
    await result
    holds = paired
    await rig.proveStart()
    await eventually(async () => {
      expect((await rig!.submission(id))?.dispatchState).toBe(state)
      expect(dispatched().filter((sent) => sent === id)).toHaveLength(times)
    })
    expect(await tookNoMessage(rig.journal())).toBe(!paired)
  }
)

it.each([false, true])('a text a busy chat kept in its queue, phone paired: %s', async (paired) => {
  rig = await createQueuedMessageTestRig()
  const running = await rig.workingSend()
  let holds = true
  const { id, result } = rig.send('from the phone', 'queue-if-active')
  only(id, () => holds)
  await result
  expect(await rig.drafts()).toMatchObject([{ messageId: id, state: 'waiting' }])
  holds = paired
  await rig.settleAccepted(running, 'running')
  await eventually(async () => {
    expect(dispatched()).toHaveLength(paired ? 2 : 1)
    expect(await rig!.drafts()).toEqual([])
  })
  if (!paired) {
    await rig.send('from the Mac', 'queue-if-active').result
    await eventually(() => expect(dispatched()).toHaveLength(2))
    expect(await rig.handoff(id)).toBeUndefined()
  }
})

it.each([true, false])(
  'a queued text waits while its condition cannot be read; then it holds: %s',
  async (holds) => {
    rig = await createQueuedMessageTestRig()
    const running = await rig.workingSend()
    let known = false
    const { id, result } = rig.send('from the phone', 'queue-if-active')
    only(id, () => {
      if (!known) {
        throw new Error('the pairings are not read yet')
      }
      return holds
    })
    await result
    await rig.send('from the Mac', 'queue-if-active').result
    await rig.settleAccepted(running, 'running')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await rig.drafts()).toHaveLength(2)
    expect(dispatched()).toHaveLength(1)
    known = true
    await eventually(() => expect(dispatched()).toHaveLength(2))
    expect(!!(await rig.handoff(id))).toBe(holds)
  }
)

it('a text the chat already took stays taken', async () => {
  rig = await createQueuedMessageTestRig({ starting: true })
  let holds = true
  const { id, result } = rig.send('from the phone')
  only(id, () => holds)
  await result
  await rig.proveStart()
  await eventually(() => expect(dispatched()).toEqual([id]))
  holds = false
  await rig.settleAccepted(id, 'taken')
  await eventually(async () => expect((await rig!.submission(id))?.dispatchState).toBe('accepted'))
  expect(dispatched()).toEqual([id])
  expect(await tookNoMessage(rig.journal())).toBe(false)
})

it('«Send all» does not carry a text whose phone is unpaired', async () => {
  rig = await createQueuedMessageTestRig()
  const finish = await openBatchTurn(rig)
  const before = dispatched()
  const phone = rig.send('from the phone', 'queue-if-active')
  await phone.result
  await rig.send('from the Mac', 'queue-if-active').result
  await finish()
  only(phone.id, () => false)
  const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
  const cards = (page.ok && page.page.queuedMessages) || []
  expect(cards).toHaveLength(2)
  const id = hostTestOperationId()
  await batchRequest(
    rig,
    { revision: cards[0]!.batchRevision!, messageIds: cards.map((card) => card.messageId) },
    id
  )()
  await eventually(async () => expect((await rig!.submission(id))?.dispatchState).toBe('rejected'))
  expect(dispatched()).toEqual(before)
})
