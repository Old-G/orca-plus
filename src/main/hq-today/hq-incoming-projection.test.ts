import { afterEach, expect, it } from 'vitest'
import { hqIntakeBellItem } from '../../shared/hq-slack-intake'
import { slackRequestBellItem } from '../../shared/hq-slack-request-bell'
import type { HqLedgerSignal } from '../../shared/hq-ledger'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { bindIncomingHold, incomingKeys } from './hq-incoming-hold'
import { incomingInput } from './hq-incoming-input'
import { captureSlackProjection, resolveSlackProjection } from './hq-incoming-projection'
import { hqIntakeOfConversation } from './hq-ledger-cards'

const ts = '1800000001.000000'
const root = '1800000000.000000'
const channel = 'C000001'
const key = `slack:${channel}:${root}`
const link =
  'https://example.slack.com/archives/C000001/p1800000001000000?thread_ts=1800000000.000000&cid=C000001'
const msg: HqLedgerSignal = {
  key,
  ts,
  link,
  at: 1800000001000,
  author: 'Reviewer',
  authorId: 'U000002',
  text: 'Only this line.\nPreserve this break.',
  fromOwner: false,
  forOwner: true,
  reader: 'slack-api',
  project: 'example',
  title: 'Example'
}
let db: PulseDb
afterEach(() => {
  bindIncomingHold(undefined)
  db?.close()
})

function fixture() {
  db = new PulseDb(':memory:')
  bindIncomingHold({ active: () => true, held: db.intake.reviews.held })
  db.ingestLedgerSignal({
    ...msg,
    ts: root,
    at: msg.at - 1000,
    text: 'Unrelated older text',
    author: 'Other',
    authorId: 'U000003'
  })
  const result = db.ingestLedgerSignal(msg)
  const row = db.attribution.card(key)!
  const runtime = {
    pulseIntake: () => db.intake,
    pulseAttribution: () => db.attribution,
    pulseRouter: () => db.router
  } as unknown as OrcaRuntimeService
  return { runtime, result, row, card: hqIntakeOfConversation(row)! }
}

it.each(['ledger', 'scout'])(
  'recovers only the authenticated individual source from a %s projection',
  (kind) => {
    const { runtime, result, card } = fixture()
    const input =
      kind === 'ledger'
        ? hqIntakeBellItem(card)
        : slackRequestBellItem(
            {
              id: `${channel}:${ts}`,
              author: 'Display',
              channelName: '',
              permalink: link,
              quote: 'Short excerpt',
              title: 'Task',
              description: '',
              foundAt: new Date(msg.at).toISOString()
            },
            null
          )
    const item = db.addInboxItem(input).record
    const before = incomingInput(runtime, item.id)!
    expect(before.conflicts.length).toBeGreaterThan(0)
    captureSlackProjection(runtime, msg, result.conversationId, 'account')
    const resolved = incomingInput(runtime, item.id)!
    expect(resolved.original).toBe(msg.text)
    expect(resolved.author).toBe(msg.author)
    expect(resolved.intake?.ts).toBe(ts)
    expect(resolved.keys).toEqual(incomingKeys(item))
    expect(resolved.conflicts).toEqual([])
    expect(resolved.basis).not.toBe(before.basis)
    expect(resolved.origin.sourceAccount).toBe('account')
    expect(db.listInbox()).toHaveLength(1)
    expect(db.listInbox()[0].id).toBe(item.id)
  }
)

it('refuses changed author, conversation, account, partial text or unrelated scout evidence', () => {
  const { runtime, result, row, card } = fixture()
  captureSlackProjection(runtime, { ...msg, forOwner: false }, result.conversationId, 'account')
  expect(resolveSlackProjection(runtime, card, null, link)).toBeNull()
  captureSlackProjection(runtime, msg, result.conversationId, 'account')
  for (const change of [
    { authorSlackId: 'U000003' },
    { conversationId: 'another' },
    { lastTs: root },
    { sourceAccount: 'another' },
    { deliveryPending: true as const }
  ]) {
    expect(resolveSlackProjection(runtime, { ...card, ...change }, null, link)).toBeNull()
  }
  expect(
    resolveSlackProjection(
      runtime,
      null,
      JSON.stringify({ id: `${channel}:${root}`, kind: 'do' }),
      link
    )
  ).toBeNull()
  const tampered = {
    ...runtime,
    pulseAttribution: () => ({
      card: () => ({ ...row, messages: [{ ...msg, text: 'Changed without proof' }] })
    })
  } as unknown as OrcaRuntimeService
  expect(resolveSlackProjection(tampered, card, null, link)).toBeNull()
})
