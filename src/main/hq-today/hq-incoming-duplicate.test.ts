import { afterEach, expect, it, vi } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqIntakeBellItem, type HqIntake } from '../../shared/hq-slack-intake'
import { hqWaitingReplyBellItems } from '../../shared/hq-waiting-reply-bell'
import { bindIncomingHold, incomingKeys, waitingKeys } from './hq-incoming-hold'
import { withIncomingOrigin } from './hq-incoming-origin'
import { incomingInput } from './hq-incoming-input'
import { incomingDelivery } from './hq-incoming-delivery'
import { reviewIdentity } from './hq-incoming-duplicate'
import type { IncomingHost } from './hq-incoming-scope'

const proof = vi.hoisted(() => ({ session: 'recipient', available: true }))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => {
  const host = {
    deps: {
      store: {
        readCommandReceipt: async () =>
          proof.available
            ? {
                verdict: 'readable',
                receipt: {
                  method: 'agentSession.send',
                  status: 'accepted',
                  sessionId: proof.session,
                  operationId: 'first',
                  callerKey: `trusted-local:hq-incoming-review:${proof.session}`,
                  result: { kind: 'journal-row' }
                }
              }
            : { verdict: 'absent' }
      }
    }
  }
  return { getStructuredAgentSessionHost: () => host }
})
let db: PulseDb
afterEach(() => {
  bindIncomingHold(undefined)
  db.close()
  proof.session = 'recipient'
  proof.available = true
})
const channel = 'C12345678',
  ts = '1792200010.000000',
  threadTs = '1792200000.000000'
const link = `https://example.slack.com/archives/${channel}/p1792200010000000?thread_ts=${threadTs}`
const card: HqIntake = {
  channel,
  ts,
  threadTs,
  venue: 'channel',
  permalink: link,
  at: 1792200010000,
  text: 'Ready',
  author: 'Reader',
  authorSlackId: 'U123456',
  links: [],
  files: [],
  summary: 'Request',
  project: null,
  repoId: null,
  sourceAccount: 'account'
}
function start() {
  db = new PulseDb(':memory:')
  const reviews = db.intake.reviews
  bindIncomingHold({ active: () => true, held: reviews.held })
  const host = {
    runtime: {
      pulseIntake: () => db.intake,
      pulseRouter: () => db.router,
      pulseListWaitings: () => db.listWaitings({ status: 'open' })
    }
  } as unknown as IncomingHost
  return { host, reviews, delivery: incomingDelivery(host) }
}
it('gives later ledger events their own ID while an earlier reviewed message is queued', () => {
  const { reviews } = start()
  const a = hqIntakeBellItem({ ...card, conversationId: 'conversation', lastTs: ts })
  const b = hqIntakeBellItem({
    ...card,
    conversationId: 'conversation',
    lastTs: '1792200012.000000',
    text: 'Later',
    permalink: link.replace('0010000000', '0012000000')
  })
  db.syncInboxKind(a.kind, [a])
  const first = db.listInbox()[0]
  const keys = incomingKeys(first)
  expect(
    reviews.claim({
      item: first,
      keys,
      operation: 'first',
      changes: 0,
      provider: 'slack',
      session: 'chat'
    })
  ).toBe(true)
  expect(reviews.begin('first', first.id, 'chat', 'body')).toBe(true)
  reviews.settle('first', first.id, 'queued', 'chat', 'first')
  db.syncInboxKind(a.kind, [b])
  db.syncInboxKind(a.kind, [b])
  expect(db.listInbox()).toHaveLength(2)
  expect(db.getInboxItem(first.id)?.refId).toBe(a.refId)
  const newer = db.listInbox().find((item) => item.dedupeKey === b.dedupeKey)!
  expect(newer.id).not.toBe(first.id)
  expect(reviews.status(newer.id)).toBeNull()
  reviews.settle('first', first.id, 'accepted', 'chat')
  expect(db.listInbox().map((item) => item.id)).toEqual([newer.id])
})
it.each(['accepted', 'skipped', 'edited', 'partial', 'account', 'lost', 'wrongChat'] as const)(
  'reconciles only the exact late duplicate from another reader: %s',
  async (scenario) => {
    const { reviews, host, delivery } = start()
    const first = db.addInboxItem(hqIntakeBellItem(card)).record
    const input = incomingInput(host.runtime, first.id)!
    const identity = reviewIdentity(input)
    expect(identity).toBeTruthy()
    const skip = scenario === 'skipped'
    expect(
      reviews.claim(
        {
          item: first,
          keys: input.keys,
          operation: 'first',
          provider: 'slack',
          changes: 0,
          identity,
          session: 'recipient'
        },
        skip
      )
    ).toBe(true)
    if (!skip) {
      expect(reviews.begin('first', first.id, 'recipient', 'body')).toBe(true)
      expect(reviews.settle('first', first.id, 'accepted', 'recipient')).toBe('accepted')
    }
    const asked = db.addWaiting({
      title: 'Check?',
      source: 'slack',
      sourceRef: `slack:${channel}:${threadTs}`,
      agentSessionId: 'asking',
      direction: 'on-them'
    })
    const waiting = db.recordWaitingReply(
      asked.id,
      withIncomingOrigin(
        {
          text: scenario === 'edited' ? 'Reader: Stop' : 'Reader: Ready',
          author: 'Reader',
          authorId: 'U123456',
          ts,
          link,
          ...(scenario === 'partial' ? { parts: ['1792200009.000000', ts] } : {})
        },
        { sourceAccount: scenario === 'account' ? 'another' : 'account' }
      )
    )!
    const second = db.addInboxItem(hqWaitingReplyBellItems([waiting], () => null)[0]).record
    expect(second.id).not.toBe(first.id)
    if (scenario === 'lost') {
      proof.available = false
    }
    if (scenario === 'wrongChat') {
      proof.session = 'asking'
    }
    const result = await delivery.status(second.id)
    expect(result.kind).toBe(scenario === 'accepted' || skip ? scenario : 'unknown')
    const observed = db.getWaiting(asked.id)
    if (scenario === 'accepted' || skip) {
      expect(db.listInbox()).toHaveLength(0)
      expect(observed?.replyDeliveredTo).toBe(skip ? null : 'recipient')
      expect(observed?.replySkipped).toBe(skip)
      expect(reviews.stats()).toMatchObject({ accepted: skip ? 0 : 1, skipped: skip ? 1 : 0 })
      expect(reviews.prior(waitingKeys(waiting))?.operation).toBe('first')
    } else {
      expect(observed?.replyDeliveredAt).toBeNull()
      expect(db.listInbox()).toHaveLength(1)
    }
  }
)
