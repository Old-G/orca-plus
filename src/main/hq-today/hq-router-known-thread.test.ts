// Owner 22.12: a reply in a thread whose chat is open stays with that chat, no second one takes it.
import { expect, it, onTestFinished, vi } from 'vitest'
import type { HqRoute } from '../../shared/hq-router'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import type { PulseWaiting } from '../../shared/pulse-types'
import { listInbox, syncInboxKind } from '../orca-plus/pulse/pulse-inbox'
import { routeHqIntake } from './hq-router'
import { hqRouterChats } from './hq-router-chats'
import { hqRouterContext } from './hq-router-context'
import { routerTargetAllowed } from './hq-router-guard'
import { hqRouterLogKey } from './hq-intake-close-route'
import { provideHqRouterNoChat } from './hq-router-fallback'
import { hqRouterSendFirstDeps } from './hq-router-send-first-deps'
import {
  c,
  hqPath,
  poll as applyKept,
  registerRouterWorld,
  scope,
  world
} from './hq-router-test-world'
import { forwardingRecordReply } from './hq-reply-forward'
import { pollHqSlackIntake, type HqSlackIntakeDeps } from './hq-slack-intake'
import { hqWaitingRouterSent, passHqWaitingReply } from './hq-waiting-reply-pass'

registerRouterWorld()

const DM = 'D0000000001'
const ROOT = '1766400000.000100'
const TS = '1766400300.000200'
const PAUSE = 5 * 60_000

const said = (extra: Partial<HqIntake> = {}): HqIntake => ({
  channel: DM,
  ts: TS,
  threadTs: ROOT,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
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

/** A question to the same person elsewhere in the DM: the poll holds the send (`manual`). */
const asked = (threadTs = '1766399000.000100') => ({
  sourceRef: `slack:${DM}:${threadTs}`,
  createdAt: Date.now() - PAUSE,
  title: 'A question',
  detail: null,
  author: 'U100'
})

function desk() {
  const w = world()
  w.openLead('lead')
  Object.assign(w.runtime, { parts: { host: { openedAgentSessionRecordStore: () => null } } })
  provideHqRouterNoChat(w.deps())
  onTestFinished(() => provideHqRouterNoChat(undefined))
  const router = w.runtime.pulseRouter()
  const rows = (includeDone = false) => listInbox(c, { kind: HQ_INTAKE_KIND, includeDone })
  const poll = (message: HqIntake | HqIntake[], extra: Partial<HqSlackIntakeDeps> = {}) =>
    pollHqSlackIntake({
      read: async (run) =>
        run({
          marked: async () => ({ drafts: [], complete: true }),
          mentioned: async () => [message].flat()
        }),
      raised: () => new Map(rows(true).map((row) => [row.dedupeKey!, row.refId])),
      handled: () =>
        new Set(rows(true).flatMap((row) => (row.doneAt === null ? [] : [row.dedupeKey!]))),
      guess: async () => ({ repoId: null, project: null, summary: '' }),
      localRequests: () => true,
      open: () => new Map(rows().map((row) => [row.dedupeKey!, row.refId])),
      sync: (kind, items, seen) => void syncInboxKind(c, kind, items, seen),
      now: Date.now,
      route: async () => threadRoute(),
      routeAllowed: async () => true,
      dmWaitings: () => [asked()],
      sendFirst: hqRouterSendFirstDeps(w.runtime, () => hqPath),
      ...extra
    })
  /** The first read shows the card, the next one after the DM pause routes it. */
  const arrive = async (message: HqIntake, extra: Partial<HqSlackIntakeDeps> = {}) => {
    await poll(message, { route: undefined, ...extra })
    vi.setSystemTime(Date.now() + PAUSE)
    await poll(message, extra)
  }
  const openChats = () => hqRouterChats(w.runtime, Date.now(), null, null, null, scope)
  return {
    w,
    router,
    poll,
    arrive,
    openChats,
    cards: () => rows().map((row) => readHqIntake(row.refId)!)
  }
}

it('a held reply stays on its card with the chat of its thread, poll after poll', async () => {
  const d = desk()
  await d.arrive(said())
  for (let polls = 0; polls < 3; polls += 1) {
    expect([d.w.launched, d.w.submitted]).toEqual([[], []])
    expect(d.cards()).toMatchObject([{ ts: TS, route: { how: 'thread', target: 'lead' } }])
    expect(d.cards()[0].sent).toBeUndefined()
    expect(d.cards()[0].noChat).toBeUndefined()
    vi.setSystemTime(Date.now() + 60_000)
    await d.poll(said())
  }
})

it('a breadcrumb our Approve recorded holds the thread the same way', async () => {
  const d = desk()
  await d.arrive(said(), {
    route: async () => threadRoute({ how: 'crumb', autoClass: 'work-crumb' })
  })
  expect(d.w.launched).toEqual([])
  expect(d.cards()).toMatchObject([{ route: { how: 'crumb', target: 'lead' } }])
  expect(d.cards()[0].noChat).toBeUndefined()
})

it('a route kept on the card goes to the review once its chat is closed', async () => {
  const d = desk()
  const held = said({ route: threadRoute({ manual: true }) })
  const cards = new Map([['card', held]])
  await applyKept(d.w.deps(), cards)
  expect(d.w.launched).toEqual([])
  expect(cards.get('card')).toEqual(held)
  c.db.exec("UPDATE sessions SET state = 'closed' WHERE session_id = 'lead'")
  await applyKept(d.w.deps(), cards)
  expect(cards.get('card')?.noChat?.pick).toBe('hq')
  expect(d.w.launched).toHaveLength(1)
})

it.each<[string, Partial<HqIntake>, Partial<HqRoute>]>([
  [
    'that chat gave it back',
    { notMine: [{ chat: 'lead', title: 'Lead', reason: 'Not mine' }] },
    {}
  ],
  ['it is in no thread', { threadTs: null }, {}],
  ['it opens a thread itself', { threadTs: TS }, {}],
  ['a model picked the chat', {}, { how: 'model' }],
  ['the breadcrumb is only text in the thread', {}, { how: 'crumb' }]
])('goes to the HQ review when %s', async (_name, extra, route) => {
  const d = desk()
  await d.arrive(said(extra), { route: async () => threadRoute(route) })
  expect(d.cards()[0].noChat?.pick).toBe('hq')
})

it.each<[string, string | null, 'hq' | undefined]>([
  ['guessed from the previous message goes to the HQ review', null, 'hq'],
  ['the owner chose for the previous message stays on the card', 'lead', undefined]
])('in one thread, a chat %s', async (_name, choice, pick) => {
  const d = desk()
  const head = said({
    ts: '1766400200.000100',
    text: 'The export is on the way',
    at: Date.now() + PAUSE - 60_000,
    route: threadRoute(),
    sent: { chat: 'lead', title: 'Lead', at: Date.now() }
  })
  syncInboxKind(c, HQ_INTAKE_KIND, [hqIntakeBellItem(head)])
  c.db.exec('UPDATE inbox SET done_at = 1')
  vi.setSystemTime(Date.now() + PAUSE)
  await d.arrive(said({ at: Date.now() }), { ownerChoice: () => choice })
  const card = d.cards().find((one) => one.ts === TS)
  expect(card?.route).toMatchObject({ how: 'thread' })
  expect(card?.noChat?.pick).toBe(pick)
})

it('an answer to the question of a chat reaches that chat once, and its card closes', async () => {
  const d = desk()
  const message = said()
  await d.arrive(message, { dmWaitings: () => [asked(ROOT)] })
  const waiting = {
    id: 'w1',
    agentSessionId: 'lead',
    title: 'A question',
    detail: null,
    sourceRef: `slack:${DM}:${ROOT}`,
    reply: message.text,
    replyTs: TS,
    repliedAt: Date.now(),
    replyDeliveredAt: null
  } as unknown as PulseWaiting
  const delivered: string[] = []
  const pass = {
    listOpen: () => [waiting],
    routerSent: hqWaitingRouterSent(
      (channel, ts) =>
        d.router.sends(hqRouterLogKey({ channel: channel!, ts })).findLast((s) => !s.refusedAt)
          ?.chat ?? null
    ),
    deliver: async (to: PulseWaiting) => {
      delivered.push(to.agentSessionId!)
      return true as const
    },
    markDelivered: () => {
      waiting.replyDeliveredAt = Date.now()
    }
  }
  const outcomes: string[] = []
  const record = forwardingRecordReply(() => waiting, {
    mechanical: () => true,
    pass: (id, ts, prompt) => passHqWaitingReply(pass, id, ts, prompt),
    liveChat: (id) => id,
    leadOf: () => null,
    deliver: async () => false,
    reopen: async () => false,
    markDelivered: () => {},
    chatName: (id) => id,
    journal: () => {},
    now: Date.now,
    log: (line) => outcomes.push(line)
  })
  const reply = { text: message.text, author: 'Ann', ts: TS }
  record('w1', reply as never)
  record('w1', reply as never)
  await vi.waitFor(() => expect(outcomes).toHaveLength(2))
  expect(outcomes).toEqual(['answer to w1: passed', 'answer to w1: gone'])
  expect(delivered).toEqual(['lead'])
  await d.poll(message, {
    dmWaitings: () => [],
    answers: () => [{ channel: DM, authorSlackId: 'U100', at: Date.now(), ts: TS, threadTs: ROOT }]
  })
  expect(d.cards()).toEqual([])
  expect([d.w.launched, d.w.submitted]).toEqual([[], []])
})

/** The real route over the real store; no model picks a chat. */
const routed = (d: ReturnType<typeof desk>, message: HqIntake) =>
  routeHqIntake(message, {
    ...hqRouterContext(d.w.runtime, scope, message, d.openChats(), [], [], new Map(), null),
    jev: null,
    fallback: async () => ({ ok: false, error: 'no model' }),
    now: Date.now
  })

const closeChat = (id: string) =>
  c.db.prepare("UPDATE sessions SET state = 'closed', closed_at = 5 WHERE session_id = ?").run(id)

/** Our message from `chat` in the thread, as the store records one the owner approved. */
function ourMessage(d: ReturnType<typeof desk>, chat: string, ts: string, at: number) {
  d.router.bindSent({ channel: DM, ts, threadTs: ts === ROOT ? null : ROOT, sender: chat, at })
  c.db
    .prepare(
      "INSERT INTO decisions (id, kind, title, context, outcome, source, decided_at) VALUES (?, 'approval', 't', ?, 'approved', 'test', ?)"
    )
    .run(`d-${ts}`, JSON.stringify({ targetId: DM, threadTs: ROOT, agentSessionId: chat }), at)
}

it('a request in a handled thread goes to the live successor, not a new HQ chat', async () => {
  const d = desk()
  d.w.openLead('next')
  d.router.bindChoice({ channel: DM, threadTs: ROOT, chat: 'lead', at: 1 })
  d.router.bindSent({ channel: DM, ts: '1766400100.000100', threadTs: ROOT, sender: 'next', at: 2 })
  closeChat('lead')
  await d.arrive(said(), {
    route: async () => routed(d, said()),
    threadState: () => ({ handled: true, waiting: false, ours: [] })
  })
  const card = d.cards().find((one) => one.ts === TS)
  expect(card?.route).toMatchObject({ target: 'next', how: 'crumb' })
  expect(d.w.launched).toEqual([])
})

it('a later request on the same card starts its chat again', async () => {
  const d = desk()
  syncInboxKind(c, HQ_INTAKE_KIND, [
    hqIntakeBellItem(said({ ts: '1766400200.000100', at: Date.now() - PAUSE }))
  ])
  c.db.exec(`UPDATE inbox SET done_at = ${Date.now() - 60_000}, done_action = 'sent'`)
  const remark = said({ text: 'Отчёт лежит у бухгалтерии' })
  const request = said({
    ts: '1766400360.000200',
    text: 'Проверь, пожалуйста, этот отчёт',
    at: remark.at + 60_000
  })
  const real: Partial<HqSlackIntakeDeps> = {
    threadState: (input) => d.router.threadState(input),
    route: async (draft) => ({
      ...(await routed(d, { ...remark, ...draft })),
      scope: scope.key
    }),
    dmWaitings: () => []
  }
  await d.arrive(remark, real)
  expect(d.cards()).toMatchObject([{ ts: TS, noStart: true }])
  expect(d.w.launched).toEqual([])

  // The search no longer returns the first message: its part comes from the saved card.
  await d.poll(request, real)
  vi.setSystemTime(Date.now() + PAUSE)
  await d.poll(request, real)
  expect(d.cards()).toMatchObject([{ ts: TS, more: [request.ts] }])
  expect(d.cards()[0].noStart).toBeUndefined()
  expect(d.w.launched).toHaveLength(1)
})

it('a mention folded into a card with no request brings its own request', async () => {
  const d = desk()
  const first = said({
    venue: 'channel',
    channel: 'C0001',
    directRequest: undefined,
    text: 'Отчёт лежит у бухгалтерии'
  })
  const text = 'Проверь, пожалуйста, этот отчёт'
  const second = { ...first, ts: '1766400360.000200', at: first.at + 1_000, text }
  await d.poll([first, second], {
    localRequests: () => false,
    threadState: () => ({ handled: true, waiting: false, ours: [] })
  })
  expect(d.cards()).toMatchObject([{ ts: TS, more: [second.ts] }])
  expect(d.cards()[0].noStart).toBeUndefined()
})

it('a mention card already up starts its chat again once its thread turns out open', async () => {
  const d = desk()
  const mention = said({
    venue: 'channel',
    channel: 'C0001',
    directRequest: undefined,
    text: 'Отчёт лежит у бухгалтерии'
  })
  const at = (handled: boolean): Partial<HqSlackIntakeDeps> => ({
    localRequests: () => false,
    threadState: () => ({ handled, waiting: false, ours: [] })
  })
  await d.poll(mention, at(true))
  expect(d.cards()).toMatchObject([{ ts: TS, noStart: true }])
  await d.poll(mention, at(false))
  expect(d.cards()).toHaveLength(1)
  expect(d.cards()[0].noStart).toBeUndefined()
})

it('the chat a closed choice replaced does not take the thread back', async () => {
  const d = desk()
  d.w.openLead('chosen')
  d.w.openLead('other')
  ourMessage(d, 'lead', ROOT, 1)
  expect((await routed(d, said())).target).toBe('lead')
  d.router.bindChoice({ channel: DM, threadTs: ROOT, chat: 'chosen', at: 2 })
  closeChat('chosen')
  expect((await routed(d, said())).target).toBe('new')
  // What the router may pick now, the check before the send lets through.
  expect(routerTargetAllowed(d.w.runtime, scope, said(), 'other', new Map())).toBe(true)
  // A ticket only the owner's tasks name, past the text's cut, is checked like one in the text (S28).
  const recap = { ...said(), ownerTasks: ['Ann - finish DEV-77'] }
  expect(routerTargetAllowed(d.w.runtime, scope, recap, 'other', new Map())).toBe(false)
})

it.each<[string, string, 'closed' | 'working', string]>([
  ['closed here routes on as an unbound thread', 'work', 'closed', 'worker'],
  ['closed in HQ routes on as an unbound thread', '_all', 'closed', 'worker'],
  ['open in another room is a conflict', 'personal', 'working', 'new'],
  ['closed in another room is a conflict', 'personal', 'closed', 'new']
])('a bound chat %s', async (_name, room, state, target) => {
  const d = desk()
  d.w.openLead('worker')
  c.db.exec("UPDATE sessions SET task_ref = 'DEV-321' WHERE session_id = 'worker'")
  c.db
    .prepare("UPDATE sessions SET workspace = ?, state = ? WHERE session_id = 'lead'")
    .run(room, state)
  d.router.bindSent({ channel: DM, ts: ROOT, threadTs: null, sender: 'lead', at: 1 })
  expect((await routed(d, said({ text: 'Please finish DEV-321' }))).target).toBe(target)
})
