// Owner 22.12: a person's message in a thread whose chat is known goes to that chat without «Send», once.
import { expect, it, onTestFinished, vi } from 'vitest'
import type { HqRoute } from '../../shared/hq-router'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { freshAnchorHint } from '../orca-plus/pulse/pulse-router-anchor-hint'
import { appendSendEvent } from '../orca-plus/pulse/pulse-chat-events'
import {
  addInboxItem,
  listInbox,
  markInboxDone,
  syncInboxKind
} from '../orca-plus/pulse/pulse-inbox'
import { setInboxCard } from '../orca-plus/pulse/pulse-inbox-card'
import {
  cancelAutoOutcome,
  ownerClosedAuto,
  reconcileRouterOutcomes
} from '../orca-plus/pulse/pulse-router-outcomes'
import { hqIntakeSentClose, hqRouterLogKey } from './hq-intake-close-route'
import { showTurnBadges } from './hq-intake-turn'
import { gateAndLogRoute } from './hq-router-auto-gate'
import { hqRouterSendFirstDeps } from './hq-router-send-first-deps'
import { provideHqRouterNoChat } from './hq-router-fallback'
import { hqThreadAnchorAgrees, keepSentCard } from './hq-router-thread-send'
import { pollHqSlackIntake, type HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqDmWaiting } from './hq-slack-request-cards'
import { c, hqPath, registerRouterWorld, scope, world } from './hq-router-test-world'

registerRouterWorld()

const ROOT = '1766400000.000100'
const TS = '1766400300.000200'

const said = (extra: Partial<HqIntake> = {}): HqIntake => ({
  channel: 'C0000000001',
  ts: TS,
  threadTs: ROOT,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'channel',
  via: 'mention',
  directRequest: true,
  sourceScope: scope.key,
  text: 'The export is ready, please continue',
  links: [],
  files: [],
  permalink: null,
  at: Date.now(),
  project: null,
  repoId: null,
  summary: '',
  ...extra
})

const NOT_MINE = { chat: 'lead', title: 'Lead', at: 1, reason: 'Not mine' }

const threadRoute = (extra: Partial<HqRoute> = {}): HqRoute => ({
  target: 'lead',
  targetTitle: 'Lead',
  repoId: null,
  project: null,
  level: 'lead',
  how: 'thread',
  why: 'This thread is with that chat',
  auto: false,
  alternatives: [],
  confidence: null,
  model: null,
  scope: scope.key,
  ...extra
})

const waiting = (extra: Partial<HqDmWaiting> = {}): HqDmWaiting => ({
  sourceRef: null,
  createdAt: Date.now() - 60_000,
  title: 'A question',
  detail: null,
  author: 'U100',
  ...extra
})

function desk(route: Partial<HqRoute> = {}) {
  const w = world()
  w.openLead('lead')
  w.openLead('other')
  const { runtime } = w
  Object.assign(runtime, {
    pulseLiveSessionOf: (id: string) => id,
    pulseListInbox: (includeDone: boolean, options = {}) =>
      listInbox(c, { includeDone, ...options }),
    pulseSetInboxCard: (id: string, change: Parameters<typeof setInboxCard>[2]) =>
      setInboxCard(c, id, change),
    pulseAddInboxItem: (input: Parameters<typeof addInboxItem>[1]) => addInboxItem(c, input),
    pulseRouterAnchor: () => ({
      fresh: (lookup: Parameters<typeof freshAnchorHint>[1], at: number) =>
        freshAnchorHint(c, lookup, at)
    })
  })
  const router = runtime.pulseRouter()
  const rows = (done = false) => listInbox(c, { kind: HQ_INTAKE_KIND, includeDone: done })
  const marks: boolean[] = []
  const routed = vi.fn(async (draft: { channel: string; ts: string; threadTs: string | null }) =>
    gateAndLogRoute(threadRoute(route), {
      mark: false,
      direct: true,
      settings: {},
      router,
      key: hqRouterLogKey(draft),
      threadTs: draft.threadTs
    })
  )
  const taken = (_card: HqIntake, on: boolean) => void marks.push(on)
  const poll = async (
    mentioned: HqIntake[],
    extra: Partial<HqSlackIntakeDeps> = {}
  ): Promise<void> => {
    await pollHqSlackIntake({
      read: async (run) =>
        run({
          marked: async () => ({ drafts: [], complete: true }),
          mentioned: async () => mentioned
        }),
      raised: () => new Map(rows(true).map((row) => [row.dedupeKey!, row.refId])),
      handled: () =>
        new Set(
          rows(true).flatMap((row) =>
            row.doneAt !== null && row.doneAction !== 'gone' ? [row.dedupeKey!] : []
          )
        ),
      guess: async () => ({ repoId: null, project: null, summary: '' }),
      localRequests: () => true,
      open: () => new Map(rows().map((row) => [row.dedupeKey!, row.refId])),
      sync: (kind, items, seen) => {
        syncInboxKind(c, kind, items, seen)
        showTurnBadges(runtime)
      },
      now: Date.now,
      route: routed,
      cardRoute: (key) =>
        router.cardRoute(key) as ReturnType<NonNullable<HqSlackIntakeDeps['cardRoute']>>,
      saveCardRoute: (key, value, at) => router.saveCardRoute(key, value, at),
      ownerChoice: (card) => router.ownerChoice(hqRouterLogKey(card)),
      pendingTurn: (card) => !!runtime.pulseIntake().turns.lookup(card),
      sendFirst: { ...hqRouterSendFirstDeps(runtime, () => hqPath), taken },
      threadSends: (card) => hqThreadAnchorAgrees(runtime, card),
      keepSent: (card) => keepSentCard(runtime, card),
      ...extra
    })
  }
  return {
    w,
    router,
    poll,
    marks,
    routed,
    rows,
    cards: () => rows().map((row) => readHqIntake(row.refId)!),
    log: (ts = TS) =>
      c.db
        .prepare('SELECT auto, outcome, chosen, reason FROM router_log WHERE key = ?')
        .get(hqRouterLogKey({ channel: 'C0000000001', ts })) as Record<string, unknown>
  }
}

it('goes to the thread chat by itself, shows it on the card and in the log', async () => {
  const d = desk()
  await d.poll([said()])
  expect(d.w.submitted).toEqual(['lead'])
  expect(d.cards()).toMatchObject([{ ts: TS, sent: { chat: 'lead', title: 'Lead' } }])
  expect(d.log()).toEqual({ auto: 1, outcome: 'sent-first', chosen: 'lead', reason: 'send-first' })
  expect(d.marks).toEqual([true])
})

it('«Wrong chat» and Cancel see the send', async () => {
  const d = desk()
  await d.poll([said(), said({ ts: '1766400400.000300', authorSlackId: 'U200', author: 'Bob' })])
  const [first, second] = d.cards()
  await hqIntakeSentClose(first, 'other', {
    deliver: async () => true,
    rewriteOutcome: (key, input) => d.router.rewriteAutoOutcome(key, input),
    now: Date.now()
  })
  expect(d.log(first.ts)).toMatchObject({ outcome: 'other', chosen: 'other', reason: 'wrong-chat' })
  cancelAutoOutcome(c, hqRouterLogKey(second), Date.now())
  expect(d.log(second.ts)).toMatchObject({ outcome: 'cancelled', chosen: null })
  expect(ownerClosedAuto(c, hqRouterLogKey(second))).toBe(true)
})

it('neither the next poll nor a restart sends it twice', async () => {
  const d = desk()
  await d.poll([said()])
  await d.poll([said()])
  await d.poll([said()])
  expect(d.w.submitted).toEqual(['lead'])
  expect(d.cards()).toMatchObject([{ sent: { chat: 'lead' } }])
})

it.each(['channel', 'dm'] as const)(
  'a stop before the poll saves its cards loses neither the send nor the card (%s)',
  async (venue) => {
    const d = desk()
    const message = said({ venue })
    // The pause of a DM is over: the card is up, not routed.
    await d.poll([message], { route: undefined })
    vi.setSystemTime(Date.now() + 5 * 60_000)
    await d
      .poll([message], {
        sync: () => {
          throw new Error('stopped')
        }
      })
      .catch(() => {})
    expect(d.w.submitted).toEqual(['lead'])
    expect(d.cards()).toMatchObject([{ sent: { chat: 'lead' } }])
    await d.poll([message])
    expect(d.w.submitted).toEqual(['lead'])
    expect(d.cards()).toMatchObject([{ sent: { chat: 'lead' } }])
  }
)

it.each<[string, Partial<HqRoute>]>([
  ['a guess that asks first', { askFirst: true }],
  ['a guessed successor', { guessedChat: true }],
  ['a pick by hand', { manual: true }],
  ['a new chat', { target: 'new' }],
  ['another signal', { how: 'question' }],
  ['a model pick', { how: 'jev' as HqRoute['how'] }]
])('%s keeps «Send»', async (_name, route) => {
  const d = desk(route)
  await d.poll([said()])
  expect(d.w.submitted).toEqual([])
  expect(d.cards()[0]?.sent).toBeUndefined()
})

it.each<[string, Partial<HqIntake>]>([
  ['no thread', { threadTs: null }],
  ['the root of a thread', { threadTs: TS }]
])('%s keeps «Send»', async (_name, extra) => {
  const d = desk()
  await d.poll([said(extra)])
  expect(d.w.submitted).toEqual([])
  expect(d.cards()).toHaveLength(1)
})

it('the setting off keeps «Send»', async () => {
  const d = desk()
  await d.poll([said()], { threadSends: () => false })
  expect(d.w.submitted).toEqual([])
  expect(d.cards()).toMatchObject([{ route: { target: 'lead' } }])
})

it('our last message in the thread came from another chat: the owner decides', async () => {
  const d = desk()
  appendSendEvent(c, {
    key: `slack:C0000000001:${ROOT}`,
    ts: '1766400100.000100',
    at: 1766400100_000,
    sessionId: 'other',
    decisionId: null
  })
  await d.poll([said()])
  expect(d.w.submitted).toEqual([])
  expect(d.cards()).toMatchObject([{ route: { target: 'lead' } }])
})

it('a question asked elsewhere does not hold it; one asked in this thread is passed by the forwarder', async () => {
  const loose = desk()
  await loose.poll([said()], { dmWaitings: () => [waiting()] })
  expect(loose.w.submitted).toEqual(['lead'])

  const ts = '1766400500.000100'
  for (const own of [
    { sourceRef: `slack:C0000000001:${ROOT}` },
    { source: `https://example.slack.com/archives/C0000000001/p${ROOT.replace('.', '')}` },
    { sourceRef: `slack:C0000000001:${ROOT}`, author: 'U999' }
  ]) {
    const d = desk()
    await d.poll([said({ ts, authorSlackId: 'U100' })], { dmWaitings: () => [waiting(own)] })
    expect(d.w.submitted).toEqual([])
  }
})

it('a question asked anywhere in the same DM keeps «Send»: the forwarder may pass it to its own chat', async () => {
  const send = async (ts: string, waitings: HqDmWaiting[]) => {
    const d = desk()
    const message = said({ channel: 'D0000000001', venue: 'dm', ts })
    await d.poll([message], { route: undefined })
    vi.setSystemTime(Date.now() + 5 * 60_000)
    await d.poll([message], { dmWaitings: () => waitings })
    return d.w.submitted
  }
  const asked = 'slack:D0000000001:1766399000.000100'
  expect(await send('1766400300.000201', [])).toEqual(['lead'])
  expect(await send('1766400300.000202', [waiting({ sourceRef: asked })])).toEqual([])
  expect(await send('1766400300.000203', [waiting({ source: asked })])).toEqual([])
  // Asked nowhere, it fits anything this person writes; the thread outweighs it.
  expect(await send('1766400300.000204', [waiting()])).toEqual(['lead'])
})

it('an answer the forwarder already passed is not sent again', async () => {
  const d = desk()
  await d.poll([said()], {
    aiHas: () => true
  })
  expect(d.w.submitted).toEqual([])
})

it('a card already up with its route waits for the owner, so an upgrade sends no old cards', async () => {
  const d = desk()
  const old = said({ route: threadRoute() })
  addInboxItem(c, { ...hqIntakeBellItem(old), kind: HQ_INTAKE_KIND })
  await d.poll([said()])
  expect(d.w.submitted).toEqual([])
})

it('the owner chose while the chat was being checked: his choice stands', async () => {
  const d = desk()
  d.w.state.beforeSubmit = () => {
    d.router.logChoice(hqRouterLogKey(said()), 'other', Date.now())
  }
  await d.poll([said()])
  expect(d.w.submitted).toEqual([])
  expect(d.log()).toMatchObject({ auto: 0, chosen: 'other' })
})

it('a message in delivery is not sent again', async () => {
  const d = desk()
  d.w.state.answer = 'pending'
  await d.poll([said()])
  expect(d.w.submitted).toEqual(['lead'])
  await d.poll([said()])
  expect(d.w.submitted).toEqual(['lead'])
  expect(d.cards()).toMatchObject([{ deliveryPending: true }])
})

it('a card that came back after its log row closed keeps «Send»: a send there leaves no trace', async () => {
  const d = desk()
  await d.poll([said()], { threadSends: () => false })
  markInboxDone(c, d.rows()[0].id, 'gone')
  reconcileRouterOutcomes(c, Date.now())
  expect(d.log()).toMatchObject({ outcome: 'gone' })
  c.db.prepare('DELETE FROM inbox').run()
  await d.poll([said()])
  expect(d.w.submitted).toEqual([])
  expect(d.cards()).toMatchObject([{ route: { target: 'lead' } }])
})

it('conversation cards of the ledger are not sent', async () => {
  const d = desk()
  const talk = said({ via: undefined, directRequest: undefined, conversationId: 'talk-1' })
  await d.poll([], { localRequests: () => false, ledgerCards: () => [talk] })
  expect(d.routed).toHaveBeenCalled()
  expect(d.w.submitted).toEqual([])
})

it('a «не моё» gives every message of the burst back', async () => {
  const d = desk()
  const more = said({ ts: '1766400310.000300', text: 'and the second table' })
  await d.poll([said({ more: [more.ts] })])
  expect(d.w.submitted).toEqual(['lead'])
  expect(d.router.sends(hqRouterLogKey(more))).toMatchObject([{ chat: 'lead', refusedAt: null }])
  vi.setSystemTime(Date.now() + 60_000)
  await d.poll([], {
    sendFirst: {
      ...hqRouterSendFirstDeps(d.w.runtime, () => hqPath),
      finishedTurns: () => [{ chat: 'lead', at: Date.now(), text: 'не моё: другая задача' }]
    }
  })
  for (const message of [said(), more]) {
    expect(d.router.sends(hqRouterLogKey(message))[0].refusedAt).not.toBeNull()
  }
  expect(hqIntakeKey(d.cards()[0])).toBe(hqIntakeKey(said()))
})

it.each<[string, Partial<HqIntake>, () => void, 'hq'?]>([
  ['stays with the chat of its thread', {}, () => {}],
  [
    'goes to the HQ review when that chat is closed',
    {},
    () => c.db.exec("UPDATE sessions SET state = 'closed' WHERE session_id = 'lead'"),
    'hq'
  ],
  ['goes to the HQ review when that chat gave it back', { notMine: [NOT_MINE] }, () => {}, 'hq'],
  [
    'goes to the HQ review when only the previous message suggests the chat',
    { threadTs: null },
    () => {},
    'hq'
  ]
])('a held reply %s', async (_name, extra, before, review) => {
  const d = desk({ manual: true })
  const message = said({ channel: 'D0000000001', venue: 'dm', ...extra })
  provideHqRouterNoChat(d.w.deps())
  onTestFinished(() => provideHqRouterNoChat(undefined))
  await d.poll([message], { route: undefined })
  before()
  vi.setSystemTime(Date.now() + 5 * 60_000)
  await d.poll([message], {
    dmWaitings: () => [waiting({ sourceRef: 'slack:D0000000001:1766399000.000100' })]
  })
  expect(d.cards()[0]?.noChat?.pick).toBe(review)
  if (!review) {
    expect([d.w.launched, d.w.submitted]).toEqual([[], []])
    expect(d.cards()).toMatchObject([{ route: { how: 'thread', target: 'lead' } }])
  }
})
