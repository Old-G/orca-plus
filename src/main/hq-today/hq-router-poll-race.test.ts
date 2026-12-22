import * as native from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { hqRouterDispatcherPrompt } from '../../shared/hq-router-fallback'
import { hqIntakeBellItem } from '../../shared/hq-slack-intake'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  HQ_INTAKE_KIND,
  hqIntakeKey,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import {
  addInboxItem,
  listInbox,
  markInboxDone,
  syncInboxKind
} from '../orca-plus/pulse/pulse-inbox'
import { setInboxCard } from '../orca-plus/pulse/pulse-inbox-card'
import { intakeTurn, showTurnBadges } from './hq-intake-turn'
import {
  HQ_INTAKE_SETTLED_ACTION,
  pollHqSlackIntake,
  type HqSlackIntakeDeps
} from './hq-slack-intake'
import { projectReceiptPass } from './hq-project-receipts'
import { provideHqRouterNoChat } from './hq-router-fallback'
import {
  HQ_TREE,
  c,
  card,
  hqPath,
  poll,
  project,
  scope,
  type World,
  registerRouterWorld,
  world
} from './hq-router-test-world'

registerRouterWorld()

/** The real poll, inbox and receipts; `meanwhile` runs between the poll's reading and its writing. */
function desk(w: World) {
  const rows = () => listInbox(c, { kind: HQ_INTAKE_KIND })
  const { turns } = w.runtime.pulseIntake()
  Object.assign(w.runtime, {
    pulseListInbox: (includeDone: boolean, options = {}) =>
      listInbox(c, { includeDone, ...options }),
    pulseSetInboxCard: (id: string, change: Parameters<typeof setInboxCard>[2]) =>
      setInboxCard(c, id, change)
  })
  const settle = projectReceiptPass(w.runtime, () => hqPath)
  return {
    cards: () => rows().map((row) => readHqIntake(row.refId)!),
    row: (ts: string) => rows().find((row) => readHqIntake(row.refId)?.ts === ts)!,
    add: (input: HqIntake) =>
      addInboxItem(c, { ...hqIntakeBellItem(input), kind: HQ_INTAKE_KIND }).record,
    /** The router's own queued send. */
    claim: (input: HqIntake) =>
      turns.claim(input, { operation: 'op', message: 'op', chat: 'lead', scope: scope.key }, true),
    settle: async (state: 'accepted' | 'rejected') => {
      w.state.settled = state
      await settle()
    },
    poll: async (
      read: { said?: HqIntake[]; ledger?: HqIntake[]; deps?: Partial<HqSlackIntakeDeps> },
      meanwhile: () => unknown = () => {}
    ) => {
      const writes: (() => void)[] = []
      await pollHqSlackIntake({
        read: async (run) =>
          run({
            marked: async () => ({ drafts: [], complete: true }),
            mentioned: async () => read.said ?? []
          }),
        raised: () =>
          new Map(
            listInbox(c, { kind: HQ_INTAKE_KIND, includeDone: true }).map((row) => [
              row.dedupeKey!,
              row.refId
            ])
          ),
        guess: async () => ({ repoId: null, project: null, summary: '' }),
        ...(read.ledger ? { ledgerCards: () => read.ledger! } : {}),
        open: () => new Map(rows().map((row) => [row.dedupeKey!, row.refId])),
        sync: (kind, items, seen) =>
          void writes.push(() => {
            syncInboxKind(c, kind, items, seen)
            showTurnBadges(w.runtime)
          }),
        now: Date.now,
        ...read.deps
      })
      await meanwhile()
      writes.forEach((write) => write())
    }
  }
}
const said = (ts: string, extra: Partial<HqIntake> = {}) =>
  card({
    ts,
    via: 'mention',
    directRequest: true,
    route: undefined,
    sourceScope: scope.key,
    ...extra
  })
const ownerSend = (w: World, input: HqIntake) =>
  intakeTurn(w.runtime, {
    card: input,
    scope: scope.key,
    owner: true,
    target: 'lead',
    prompt: 'Check',
    validate: () => {}
  })

const hqSession = () => ({
  sessionId: 'chat-0',
  worktreeId: HQ_TREE.replace('/hq', hqPath),
  agent: 'claude' as const,
  workspace: 'work',
  project: null,
  address: null,
  state: 'working' as const,
  contextPct: null,
  taskRef: null,
  parentSessionId: null,
  at: Date.now()
})

it.each([
  ['accepted', 'pending'],
  ['rejected', 'pending'],
  ['accepted', 'sent meanwhile'],
  ['rejected', 'sent meanwhile']
] as const)(
  'a poll that folds a new line into a direct message leaves its settled card alone: %s, %s',
  async (state, when) => {
    const w = world()
    const d = desk(w)
    const first = said('1.001')
    d.add(when === 'pending' ? { ...first, deliveryPending: true } : first)
    if (when === 'pending') {
      d.claim(first)
    }
    let before: string | null = null
    await d.poll({ said: [first, said('1.002', { text: 'And the totals' })] }, async () => {
      if (when !== 'pending') {
        d.claim(first)
      }
      await d.settle(state)
      before = d.row('1.001').refId
    })
    expect(d.row('1.001').refId).toBe(before)
    const live = readHqIntake(before)!
    expect(state === 'accepted' ? live.sent?.chat : live.noChat?.stop).toBe(
      state === 'accepted' ? 'lead' : 'rejected'
    )
    // The line that arrived meanwhile is not lost and does not join the settled card.
    await d.poll({ said: [first, said('1.002', { text: 'And the totals' })] })
    expect(d.cards().some((one) => one.ts === '1.002')).toBe(true)
  }
)

it.each(['a new line', 'an edit'])(
  "the owner's Send between the poll's reading and writing stays «delivering»: %s",
  async (change) => {
    const w = world()
    const d = desk(w)
    w.state.answer = 'pending'
    const first = said('1.001')
    d.add(first)
    const later =
      change === 'an edit'
        ? [said('1.001', { text: 'Please check the totals' })]
        : [first, said('1.002', { text: 'And the totals' })]
    await d.poll({ said: later }, () => ownerSend(w, first))
    expect(readHqIntake(d.row('1.001').refId)).toMatchObject({ deliveryPending: true })
    // Its receipt has to match what was sent, so nothing joins the card now.
    expect(readHqIntake(d.row('1.001').refId)?.more).toBeUndefined()
    if (change === 'an edit') {
      expect(readHqIntake(d.row('1.001').refId)?.text).toBe('Please check the totals')
    }
    await d.poll({ said: later })
    expect(d.cards().map((one) => [one.ts, !!one.deliveryPending])).toEqual(
      expect.arrayContaining(
        change === 'an edit'
          ? [['1.001', true]]
          : [
              ['1.001', true],
              ['1.002', false]
            ]
      )
    )
    expect(w.submitted).toEqual(['lead'])
  }
)

it('a conversation whose card settled meanwhile gets no second card and keeps its result', async () => {
  const w = world()
  const d = desk(w)
  const talk = card({ via: 'mention', conversationId: 'c1', lastTs: '1.001' })
  d.add(talk)
  d.claim(talk)
  const news = { ...talk, lastTs: '1.002', text: 'Please check the numbers\nAny news?' }
  await d.poll({ ledger: [news] }, () => d.settle('accepted'))
  expect(d.cards()).toMatchObject([{ lastTs: '1.001', sent: { chat: 'lead' } }])
  await d.poll({ ledger: [news] })
  expect(d.cards()).toMatchObject([{ lastTs: '1.002' }])
})

it('a poll neither rewrites nor closes an external card that changed or arrived meanwhile', async () => {
  const w = world()
  const d = desk(w)
  const task = card({ channel: 'gitlab', ts: 'n1', deliveryPending: true })
  d.add(task)
  d.claim(task)
  await d.poll({}, async () => {
    await d.settle('accepted')
    d.add(card({ channel: 'gitlab', ts: 'n2' }))
  })
  expect(d.cards().map((one) => [one.ts, one.sent?.chat])).toEqual(
    expect.arrayContaining([
      ['n1', 'lead'],
      ['n2', undefined]
    ])
  )
})

it('a badge no recorded turn stands behind is cleared', async () => {
  const w = world()
  const d = desk(w)
  d.add(said('1.001', { deliveryPending: true }))
  await d.poll({ said: [said('1.001')] })
  expect(d.cards()).toHaveLength(1)
  expect(d.cards()[0].deliveryPending).toBeUndefined()
})

it.each(['rejected', 'accepted'] as const)(
  'a skipped card whose chat then %s the message only loses its mark',
  async (state) => {
    const w = world()
    desk(w)
    const input = card({ deliveryPending: true })
    const { record } = addInboxItem(c, { ...hqIntakeBellItem(input), kind: HQ_INTAKE_KIND })
    w.runtime
      .pulseIntake()
      .turns.claim(input, { operation: 'op', message: 'op', chat: 'lead', scope: scope.key }, true)
    markInboxDone(c, record.id, 'skipped')
    w.state.settled = state
    const marks: boolean[] = []
    const pass = projectReceiptPass(w.runtime, () => hqPath, {
      taken: (_card, on) => marks.push(on)
    })
    await pass()
    await pass()
    expect(marks).toEqual(state === 'rejected' ? [false] : [])
    expect(listInbox(c, { kind: HQ_INTAKE_KIND, includeDone: true })).toMatchObject([
      { refId: record.refId, doneAction: 'skipped' }
    ])
    expect(w.submitted).toEqual([])
  }
)

it("the owner's own queued send gets neither the review's project nor its mark", async () => {
  const w = world()
  w.openLead('lead')
  w.state.answer = 'pending'
  const input = card(project())
  await ownerSend(w, input)
  const key = hqIntakeKey(input)
  const cards = new Map([[key, input]])
  const marks: boolean[] = []
  await poll(w.deps(), cards, [], [], marks)
  expect(cards.get(key)).toEqual({ ...input, deliveryPending: true })
  expect(marks).toEqual([])
  expect(w.submitted).toEqual(['lead'])
})

it.each(['accepted', 'rejected'] as const)(
  'a second line joins the HQ chat its first line still waits in, once each: first %s',
  async (state) => {
    const w = world()
    const d = desk(w)
    const noChat = w.deps()
    provideHqRouterNoChat(noChat)
    onTestFinished(() => provideHqRouterNoChat(undefined))
    w.state.answer = 'pending'
    const first = said('1.001', { route: card().route })
    const cards = new Map([[hqIntakeKey(first), first]])
    await poll(noChat, cards)
    d.add(cards.get(hqIntakeKey(first))!)
    const second = said('1.002', { text: 'And check the totals too' })
    vi.setSystemTime(Date.now() + 5 * 60_000)
    const { turns } = w.runtime.pulseIntake()
    const read = {
      said: [first, second],
      deps: {
        localRequests: () => true,
        route: async () => card().route!,
        cardRoute: () => undefined,
        saveCardRoute: () => {},
        pendingTurn: (one: HqIntake) => !!turns.lookup(one),
        sendFirst: {
          finishedTurns: () => [],
          sends: (key: string) => w.runtime.pulseRouter().sends(key),
          now: Date.now
        } as unknown as HqSlackIntakeDeps['sendFirst']
      }
    }
    await d.poll(read)
    // The first look only starts the pause that collects a burst.
    vi.setSystemTime(Date.now() + 5 * 60_000)
    // The chat is not in Pulse yet: the line waits, no second chat opens.
    await d.poll(read)
    expect(w.submitted).toEqual(['chat-0'])
    w.runtime.pulseNoteSessions([hqSession()])
    await d.poll(read)
    const prompts = vi.mocked(native.submitNativeTurn).mock.calls.map(([, text]) => text)
    expect(prompts[1]).toContain(hqRouterDispatcherPrompt('').trim().split('\n')[0])
    expect(w.launched).toEqual(['chat-0'])
    expect(w.submitted).toEqual(['chat-0', 'chat-0'])
    expect(d.cards().map((one) => [one.ts, one.deliveryPending])).toEqual(
      expect.arrayContaining([
        ['1.001', true],
        ['1.002', true]
      ])
    )
    await d.settle(state)
    await d.poll(read)
    expect(d.cards()).toHaveLength(2)
    expect(w.launched).toEqual(['chat-0'])
    expect(w.submitted).toEqual(['chat-0', 'chat-0'])
  }
)

it.each(['accepted', 'rejected'] as const)(
  'a first line %s while the second is being routed opens no second HQ chat',
  async (state) => {
    const w = world()
    const d = desk(w)
    const deps = w.deps()
    w.state.answer = 'pending'
    const first = said('1.001', { route: card().route })
    const cards = new Map([['first', first]])
    await poll(deps, cards)
    d.add(cards.get('first')!)
    await d.settle(state)
    const second = said('1.002', { route: card().route, text: 'And check the totals too' })
    // The follow-up is visited first, and its first line is an old message Slack showed late.
    const read = new Map([
      ['second', second],
      ['first', { ...cards.get('first')!, at: Date.now() - 2 * 60 * 60_000 }]
    ])
    w.runtime.pulseNoteSessions([hqSession()])
    await poll(deps, read, ['first', 'second'])
    expect(w.launched).toEqual(['chat-0'])
    expect(w.submitted).toEqual(state === 'accepted' ? ['chat-0', 'chat-0'] : ['chat-0'])
    // Given back: the next poll reads the settled card and the second line gets its own review.
    if (state === 'rejected') {
      read.set('first', readHqIntake(d.row('1.001').refId)!)
      await poll(deps, read, ['first', 'second'])
      expect(w.submitted).toHaveLength(2)
    }
  }
)

it("a chat the owner queued a message to is not the router's to add more to", async () => {
  const w = world()
  w.state.answer = 'pending'
  await ownerSend(w, card())
  expect(w.deps().waitingIn?.(card())).toBeNull()
})

const change = (id: string, next: HqIntake) => {
  const { title, body, refId } = hqIntakeBellItem(next)
  setInboxCard(c, id, { title, body: body ?? null, refId: refId ?? null })
}
const inTheChat = () => {
  const at = Date.now() - 10 * 60_000
  return card({ via: 'mention', sent: { chat: 'lead', title: null, at } })
}

/** A poll that finds the chat done with the card; `meanwhile` runs just before the poll writes. */
async function pollDone(d: ReturnType<typeof desk>, meanwhile: () => unknown = () => {}) {
  await d.poll({
    deps: {
      sync: (kind, items, seen) => {
        meanwhile()
        syncInboxKind(c, kind, items, seen)
      },
      settle: (key) => {
        const row = listInbox(c, { kind: HQ_INTAKE_KIND }).find((one) => one.dedupeKey === key)
        if (row) {
          markInboxDone(c, row.id, HQ_INTAKE_SETTLED_ACTION)
        }
      },
      sendFirst: {
        finishedTurns: () => [{ chat: 'lead', at: Date.now() - 5 * 60_000, text: 'Checked.' }],
        lastSendTo: () => null,
        sends: () => [{ chat: 'lead', at: Date.now() - 10 * 60_000, refusedAt: null }],
        now: () => Date.now()
      } as never
    }
  })
}

it('a card its chat is done with closes, unless it changed while the poll worked', async () => {
  const d = desk(world())
  const input = inTheChat()
  const { id } = d.add(input)
  const now = { ...input, sent: { chat: 'other', title: null, at: Date.now() } }
  await pollDone(d, () => change(id, now))
  expect(d.cards()).toMatchObject([{ sent: { chat: 'other' } }])
  change(id, input)
  await pollDone(d)
  expect(d.cards()).toEqual([])
})

it('a card with a new send under way stays up and closes once that send came back', async () => {
  const d = desk(world())
  const input = inTheChat()
  const { id } = d.add(input)
  await pollDone(d, () => change(id, { ...input, deliveryPending: true }))
  expect(d.cards()).toMatchObject([{ deliveryPending: true }])
  await pollDone(d)
  expect(d.cards()).toMatchObject([{ deliveryPending: true }])
  const { deliveryPending: _sending, ...returned } = d.cards()[0]
  change(id, returned)
  await pollDone(d)
  expect(d.cards()).toEqual([])
})

it('a message this poll sent to a new chat closes even when its card changed meanwhile', async () => {
  const d = desk(world())
  const mark = card({ newMark: true, route: undefined })
  const mention = card({ via: 'mention', route: undefined })
  const { id } = d.add(mention)
  const started: string[] = []
  const deps: Partial<HqSlackIntakeDeps> = {
    read: async (run) =>
      run({
        marked: async () => ({ drafts: [mark], complete: true }),
        mentioned: async () => []
      }),
    route: async () => ({ ...card().route!, how: 'new-mark' }),
    autoSend: async (input) => !!started.push(input.ts),
    sync: (kind, items, seen) => {
      change(id, { ...mention, summary: 'Changed' })
      syncInboxKind(c, kind, items, seen)
    },
    settle: () => void markInboxDone(c, id, HQ_INTAKE_SETTLED_ACTION)
  }
  await d.poll({ deps })
  expect(started).toEqual(['1.001'])
  expect(d.cards()).toEqual([])
})
