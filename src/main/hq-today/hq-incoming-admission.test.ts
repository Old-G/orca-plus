import { expect, it } from 'vitest'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as session,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { submitNativeTurn } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqIntakeBellItem } from '../../shared/hq-slack-intake'
import { bindIncomingHold, incomingKeys } from './hq-incoming-hold'
import { incomingDelivery } from './hq-incoming-delivery'
import type { IncomingHost, IncomingRoute } from './hq-incoming-scope'
import type { PreparedIncoming } from './hq-incoming-memory'

it('allows a new Board decision only after the real queue refuses the write without a draft or receipt', async () => {
  const rig = await createQueuedMessageTestRig()
  const db = new PulseDb(':memory:')
  setStructuredAgentSessionHost(rig.host)
  const store = db.intake.reviews
  bindIncomingHold({ active: () => true, held: store.held })
  try {
    await rig.workingSend()
    await rig.host.tabs.setSessionTabVisibility(session, true)
    expect(rig.host.tabs.isSessionTabVisible(session)).toBe(true)
    for (let i = 0; i < 4; i++) {
      expect(await rig.send('x'.repeat(200000), 'queue-if-active').result).toMatchObject({
        ok: true
      })
    }
    const before = await rig.drafts()
    const operation = hostTestOperationId()
    let checked = false
    const refusal = await submitNativeTurn(
      session,
      'test',
      'hq-incoming-review',
      operation,
      () => {},
      () => {
        checked = true
      }
    )
    expect(checked).toBe(true)
    expect(refusal).toMatchObject({
      kind: 'refused',
      refusal: { details: { reason: 'queueTooLarge' } }
    })
    expect(await rig.host.reads.sendAnswer(session, operation)).toEqual({ kind: 'absent' })
    expect(await rig.store.readCommandReceipt({ kind: 'global' }, operation)).toEqual({
      verdict: 'absent'
    })
    const item = db.addInboxItem(
      hqIntakeBellItem({
        channel: 'C111111',
        ts: '1800000001.000000',
        threadTs: null,
        author: 'Reader',
        authorSlackId: 'U111111',
        venue: 'channel',
        text: 'Test',
        links: [],
        files: [],
        permalink: null,
        at: 1800000001000,
        repoId: null,
        project: null,
        summary: 'Review'
      })
    ).record
    const keys = incomingKeys(item)
    const host = { runtime: { pulseIntake: () => db.intake } } as unknown as IncomingHost
    const route = {
      session,
      worktree: rig.store.getRecord(session)!.location.workspaceId
    } as IncomingRoute
    const snapshot = { input: { waiting: null, item, keys, source: 'slack' } } as PreparedIncoming
    const result = await incomingDelivery(host).send(snapshot, route, 'Test', 0, () => true)
    const prior = store.status(item.id)!
    expect(store.fingerprint(prior.operation)).toBeTruthy()
    expect(await rig.host.reads.sendAnswer(session, prior.operation)).toEqual({ kind: 'absent' })
    expect(await rig.drafts()).toEqual(before)
    expect(result.kind).toBe('rejected')
    expect(store.prior(keys)).toBeNull()
    expect(
      store.claim({ item, keys, provider: 'slack', operation: 'skip', changes: 0 }, true)
    ).toBe(true)
  } finally {
    bindIncomingHold(undefined)
    setStructuredAgentSessionHost(null)
    db.close()
    await rig.dispose()
  }
})
it('links the real returned draft to its original journal admission before accepting a withdrawal', async () => {
  const { sendAgentTurn } = await import('../runtime/orchestration/turn-delivery/send-agent-turn')
  const { hostTestMessage } =
    await import('../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture')
  const { agentSessionFailureWords } =
    await import('../../shared/agent-session/failures/agent-session-failure-words')
  const { incomingBody } = await import('./hq-incoming-receipt')
  const rig = await createQueuedMessageTestRig()
  const db = new PulseDb(':memory:')
  const store = db.intake.reviews
  const release = rig.holdNextStart()
  bindIncomingHold({ active: () => true, held: store.held })
  setStructuredAgentSessionHost(rig.host)
  try {
    const item = db.addInboxItem(
      hqIntakeBellItem({
        channel: 'C111111',
        ts: '1800000001.000000',
        threadTs: null,
        author: 'Reader',
        authorSlackId: 'U111111',
        venue: 'channel',
        text: 'Test',
        links: [],
        files: [],
        permalink: null,
        at: 1800000001000,
        repoId: null,
        project: null,
        summary: 'Review'
      })
    ).record
    const keys = incomingKeys(item)
    const operation = hostTestOperationId()
    expect(store.claim({ item, keys, operation, provider: 'slack', session, changes: 0 })).toBe(
      true
    )
    expect(store.begin(operation, item.id, session, incomingBody(session, 'test'))).toBe(true)
    const sent = await sendAgentTurn({
      host: rig.host,
      kind: 'structured-session',
      sessionId: session,
      callerKey: `trusted-local:hq-incoming-review:${session}`,
      admissionOnly: true,
      turn: {
        operationId: operation,
        expectedRuntimeFence: 1,
        delivery: 'queue',
        body: hostTestMessage('test')
      }
    })
    expect(sent).toMatchObject({ kind: 'sent', clientMessageId: operation })
    store.settle(operation, item.id, 'unknown', session, operation)
    expect(await rig.store.readCommandReceipt({ kind: 'global' }, operation)).toMatchObject({
      verdict: 'readable',
      receipt: { status: 'accepted', result: { kind: 'journal-row' } }
    })
    const pending = await rig.submission(operation)
    await rig.journal().write({
      kind: 'hold-unsent',
      fence: 1,
      ...(pending?.handedOverAt !== undefined ? { unrun: true as const } : {}),
      hold: {
        cause: 'chatClosed',
        returned: agentSessionFailureWords({ kind: 'notSignedIn' }, { surface: 'rejection' })
      }
    })
    expect(await rig.submission(operation)).toMatchObject({
      dispatchState: 'rejected',
      keptAsQueuedMessageId: operation
    })
    const delivery = incomingDelivery({
      runtime: { pulseIntake: () => db.intake }
    } as unknown as IncomingHost)
    expect((await delivery.status(item.id)).kind).toBe('queued')
    expect(store.prior(keys)).toBeTruthy()
    expect(await rig.deleteQueued(operation)).toMatchObject({ ok: true })
    expect((await delivery.status(item.id)).kind).toBe('rejected')
    expect(store.prior(keys)).toBeNull()
  } finally {
    release()
    bindIncomingHold(undefined)
    setStructuredAgentSessionHost(null)
    db.close()
    await rig.dispose()
  }
})
