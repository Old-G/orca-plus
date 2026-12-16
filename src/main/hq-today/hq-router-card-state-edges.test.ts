// Router v3 T2b: the edges Codex found after T2 — a skipped answer is not «Already in work» (1), two
// threads of one DM are two requests (2), and a head the router closed by itself keeps its series (5).
import { afterEach, describe, expect, it } from 'vitest'
import type { HqRoute } from '../../shared/hq-router'
import { hqIntakeKey, type HqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { aiMarkOf, finishAiMark, recordAiTaken } from '../orca-plus/pulse/pulse-ai-marks'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import {
  recordRouterRefusal,
  recordRouterSend,
  routerLastSendTo,
  routerSendsOf
} from '../orca-plus/pulse/pulse-router-sends'
import {
  addWaiting,
  getWaiting,
  listWaitings,
  markWaitingReplyDelivered,
  recordWaitingReply
} from '../orca-plus/pulse/pulse-waitings'
import { hqAnswerThreadOf, type HqIntakeAnswer } from './hq-intake-answers'
import { hqRouterLogKey } from './hq-intake-close-route'
import { hqRouterTakenBy } from './hq-router-card-state'
import { hqRouterTakenOf } from './hq-router-card-state-deps'
import type { HqRouterSendFirstDeps } from './hq-router-send-first'
import { hqRouterSeriesRoute } from './hq-router-taken'
import { pollHqSlackIntake, type HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import { skipHqWaitingReply } from './hq-waiting-reply-pass'

const NOW = Date.UTC(2026, 11, 3, 9)
const MIN = 60_000
const DM = 'D0AAAAAAAAA'
const open: PulseCore[] = []
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})
function core(): PulseCore {
  let n = 0
  const c = new PulseCore(':memory:', { now: () => NOW, newId: () => `id${++n}` })
  open.push(c)
  return c
}

const link = (ts: string, thread?: string): string =>
  `https://acme.slack.com/archives/${DM}/p${ts.replace('.', '')}${
    thread ? `?thread_ts=${thread}&cid=${DM}` : ''
  }`

/** Ann's DM to the owner, top level unless `threadTs` says otherwise. */
function dm(ts: string, at: number, extra: Partial<HqIntakeDraft> = {}): HqIntakeDraft {
  return {
    channel: DM,
    ts,
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'U1',
    venue: 'dm',
    text: `message ${ts}`,
    links: [],
    files: [],
    permalink: link(ts),
    at,
    ...extra
  }
}

const route = (extra: Partial<HqRoute> = {}): HqRoute => ({
  target: 'a',
  targetTitle: 'A',
  repoId: null,
  project: null,
  level: 'worker',
  how: 'model',
  why: 'Jev picked it',
  auto: false,
  alternatives: [],
  confidence: 0.6,
  model: 'Jev',
  ...extra
})

function wired(c: PulseCore) {
  const sent: { chat: string; card: HqIntake }[] = []
  const used: Pick<
    HqRouterSendFirstDeps,
    'deliver' | 'sends' | 'recordSend' | 'recordRefusal' | 'lastSendTo' | 'candidate' | 'now'
  > = {
    deliver: async (chat, intake) => (sent.push({ chat, card: intake }), true),
    sends: (key) => routerSendsOf(c, key),
    recordSend: (key, chat, at) => recordRouterSend(c, key, chat, at),
    recordRefusal: (key, chat, at, reason) => recordRouterRefusal(c, key, chat, at, reason),
    lastSendTo: (chat, at) => routerLastSendTo(c, chat, at),
    candidate: () => true,
    now: () => NOW
  }
  // Why: the poll reads only these, and no finished turns — nothing settles or closes in these tests.
  const deps = {
    ...used,
    finishedTurns: () => [],
    rewriteOutcome: () => undefined,
    reopenOutcome: () => undefined,
    unmarkAuto: () => undefined,
    sentBefore: () => null,
    ownerClosed: () => false
  } as unknown as HqRouterSendFirstDeps
  return { deps, sent }
}

describe('router v3 T2b (1): a skipped answer is not «Already in work»', () => {
  /** A waiting of chat-lead on Ann, answered in her DM a minute before the 👾. */
  function answered(c: PulseCore) {
    const waiting = addWaiting(c, {
      direction: 'on-them',
      title: 'Ann: the export',
      source: 'slack',
      agentSessionId: 'chat-lead'
    })
    recordWaitingReply(c, waiting.id, {
      text: 'done',
      author: 'Ann',
      ts: '1796000000.000100',
      link: link('1796000000.000100')
    })
    return waiting.id
  }
  const answer = (waitingId: string): HqIntakeAnswer => ({
    channel: DM,
    authorSlackId: 'U1',
    at: NOW - 2 * MIN,
    ts: '1796000000.000100',
    waitingId,
    threadTs: null
  })
  function takenOf(
    c: PulseCore,
    waitingId: string,
    liveChat = (id: string) => id,
    onAlready?: Parameters<typeof hqRouterTakenOf>[4]
  ) {
    const runtime = {
      pulseListWaitings: (filter: Parameters<typeof listWaitings>[1]) => listWaitings(c, filter),
      pulseRouter: () => ({
        liveChat,
        chatName: (id: string) => `name ${id}`,
        aiMarkOf: (channel: string, ts: string) => aiMarkOf(c, channel, ts)
      })
    } as unknown as Parameters<typeof hqRouterTakenOf>[0]
    return hqRouterTakenOf(runtime, wired(c).deps, () => [answer(waitingId)], undefined, onAlready)!
  }
  const mark = dm('1796000100.000100', NOW - MIN)

  it('Skip and a thanks mark the answer handled but skipped; a pass or a wake does not', () => {
    const c = core()
    const id = answered(c)
    const marked: unknown[][] = []
    skipHqWaitingReply(
      {
        listOpen: () => listWaitings(c, { status: 'open' }),
        deliver: async () => true,
        markDelivered: (...args) => {
          marked.push(args)
          markWaitingReplyDelivered(c, ...args)
        }
      },
      id,
      '1796000000.000100'
    )
    expect(marked).toEqual([[id, '1796000000.000100', true]])
    expect(getWaiting(c, id)).toMatchObject({ replyDeliveredAt: NOW, replySkipped: true })

    const d = core()
    const woken = answered(d)
    markWaitingReplyDelivered(d, woken, '1796000000.000100')
    expect(getWaiting(d, woken)).toMatchObject({ replyDeliveredAt: NOW, replySkipped: false })
  })

  it('a Pass that lands after a Skip of the same answer says a chat has it (race, Codex r1)', () => {
    const c = core()
    const id = answered(c)
    markWaitingReplyDelivered(c, id, '1796000000.000100', true)
    expect(getWaiting(c, id)).toMatchObject({ replySkipped: true })
    markWaitingReplyDelivered(c, id, '1796000000.000100')
    expect(getWaiting(c, id)).toMatchObject({ replyDeliveredAt: NOW, replySkipped: false })
    // a second Skip cannot take it back
    markWaitingReplyDelivered(c, id, '1796000000.000100', true)
    expect(getWaiting(c, id)).toMatchObject({ replySkipped: false })
  })

  it('Send to… / New chat after a Skip in flight upgrades the answer to delivered (Codex r2)', () => {
    const c = core()
    const id = answered(c)
    const deps = {
      listOpen: () => listWaitings(c, { status: 'open' }),
      deliver: async () => true,
      markDelivered: (waitingId: string, replyTs?: string, skipped?: boolean, to?: string) => {
        markWaitingReplyDelivered(c, waitingId, replyTs, skipped, to)
      }
    }
    skipHqWaitingReply(deps, id, '1796000000.000100')
    expect(getWaiting(c, id)).toMatchObject({ replySkipped: true })
    skipHqWaitingReply(deps, id, '1796000000.000100', { to: 'chat-9' })
    // Codex 04.12: the chat the owner picked has it, not the asker.
    expect(getWaiting(c, id)).toMatchObject({
      replyDeliveredAt: NOW,
      replySkipped: false,
      replyDeliveredTo: 'chat-9'
    })
  })

  it('a newer answer clears the skip', () => {
    const c = core()
    const id = answered(c)
    markWaitingReplyDelivered(c, id, '1796000000.000100', true)
    recordWaitingReply(c, id, { text: 'one more', author: 'Ann', ts: '1796000050.000100' })
    expect(getWaiting(c, id)).toMatchObject({ replyDeliveredAt: null, replySkipped: false })
  })

  it('A2 takes a 👾 near a passed answer as in work, near a skipped one not', () => {
    const c = core()
    const id = answered(c)
    markWaitingReplyDelivered(c, id, '1796000000.000100', true)
    expect(takenOf(c, id)(mark)).toBeNull()

    const d = core()
    const passed = answered(d)
    markWaitingReplyDelivered(d, passed, '1796000000.000100')
    expect(takenOf(d, passed)(mark)).toMatchObject({ chat: 'chat-lead', title: 'name chat-lead' })
  })

  it('owner 09.12: a 👾 on a message a chat took any way is «Already in work», with a bell line', () => {
    const c = core()
    const id = answered(c)
    const bell: unknown[] = []
    const onAlready: Parameters<typeof hqRouterTakenOf>[4] = (draft, taken, done) =>
      void bell.push({ ts: draft.ts, chat: taken.chat, done })
    // No answer passed near it; the chat replied in the 👾'd message's thread (the ai record).
    expect(takenOf(c, id, undefined, onAlready)(mark)).toBeNull()
    recordAiTaken(c, { channel: DM, ts: mark.ts, chat: 'chat-7', via: 'reply', at: NOW - MIN })
    expect(takenOf(c, id, undefined, onAlready)(mark)).toMatchObject({
      chat: 'chat-7',
      title: 'name chat-7'
    })
    finishAiMark(c, { channel: DM, ts: mark.ts, chat: 'chat-7', at: NOW })
    takenOf(c, id, undefined, onAlready)(mark)
    expect(bell).toEqual([
      { ts: mark.ts, chat: 'chat-7', done: false },
      { ts: mark.ts, chat: 'chat-7', done: true }
    ])
  })

  it('a waiting with no asking chat is in work in the chat the owner picked (Codex r2)', () => {
    const c = core()
    const waiting = addWaiting(c, {
      direction: 'on-them',
      title: 'Ann: the export',
      source: 'slack'
    })
    recordWaitingReply(c, waiting.id, {
      text: 'done',
      author: 'Ann',
      ts: '1796000000.000100',
      link: link('1796000000.000100')
    })
    markWaitingReplyDelivered(c, waiting.id, '1796000000.000100', false, 'chat-9')
    expect(takenOf(c, waiting.id)(mark)).toMatchObject({ chat: 'chat-9' })
  })

  it('the picked chat has the answer even after it handed off; only the asker follows succession (Codex r3)', () => {
    const heir = (id: string) => `${id}-next`
    const c = core()
    const picked = answered(c)
    markWaitingReplyDelivered(c, picked, '1796000000.000100', false, 'chat-9')
    expect(takenOf(c, picked, heir)(mark)).toMatchObject({ chat: 'chat-9' })
    const d = core()
    const passed = answered(d)
    markWaitingReplyDelivered(d, passed, '1796000000.000100')
    expect(takenOf(d, passed, heir)(mark)).toMatchObject({ chat: 'chat-lead-next' })
  })
})

describe('router v3 T2b (2): two threads of one DM are two requests', () => {
  const base = {
    sends: () => [],
    passedTo: () => ({ chat: 'chat-lead', at: NOW - MIN }),
    chatInfo: () => ({ title: 'Lead', report: null })
  }
  const answer = (ts: string, threadTs: string | null | undefined): HqIntakeAnswer => ({
    channel: DM,
    authorSlackId: 'U1',
    at: NOW - 3 * MIN,
    ts,
    waitingId: 'w1',
    threadTs
  })
  const run = (draft: HqIntakeDraft, a: HqIntakeAnswer) =>
    hqRouterTakenBy(draft, { ...base, answers: [a] })

  it('reads the thread from the answer link: a reply names it, a top-level message is null, no link unknown', () => {
    expect(hqAnswerThreadOf(link('1796000300.000100', '1796000000.000100'))).toBe(
      '1796000000.000100'
    )
    expect(hqAnswerThreadOf(link('1796000300.000100'))).toBeNull()
    expect(hqAnswerThreadOf(null)).toBeUndefined()
  })

  it('an answer in one thread and a 👾 in another thread are apart', () => {
    const inX = answer('1796000300.000100', '1796000000.000100')
    const inY = dm('1796000400.000100', NOW - MIN, { threadTs: '1796000200.000100' })
    expect(run(inY, inX)).toBeNull()
  })

  it('the top level goes with any thread — an answer can span both (Codex r1)', () => {
    const inX = answer('1796000300.000100', '1796000000.000100')
    expect(run(dm('1796000400.000100', NOW - MIN), inX)).toMatchObject({ chat: 'chat-lead' })
    const inY = dm('1796000400.000100', NOW - MIN, { threadTs: '1796000200.000100' })
    expect(run(inY, answer('1796000300.000100', null))).toMatchObject({ chat: 'chat-lead' })
  })

  it('the same thread, or the top level twice, is one request', () => {
    const inX = answer('1796000300.000100', '1796000000.000100')
    expect(
      run(dm('1796000400.000100', NOW - MIN, { threadTs: '1796000000.000100' }), inX)
    ).toMatchObject({ chat: 'chat-lead' })
    expect(
      run(dm('1796000400.000100', NOW - MIN), answer('1796000300.000100', null))
    ).toMatchObject({ chat: 'chat-lead' })
  })

  it('a thread root belongs to its thread and to the top level', () => {
    // The 👾 is on the root of the thread the answer is in.
    const root = dm('1796000000.000100', NOW - MIN, { threadTs: '1796000000.000100' })
    expect(run(root, answer('1796000300.000100', '1796000000.000100'))).toMatchObject({
      chat: 'chat-lead'
    })
    // The answer is the root of the thread the 👾 is in.
    const reply = dm('1796000400.000100', NOW - MIN, { threadTs: '1796000300.000100' })
    expect(run(reply, answer('1796000300.000100', null))).toMatchObject({ chat: 'chat-lead' })
    // A root answer (thread_ts = its own ts) is at the top level too.
    expect(
      run(dm('1796000400.000100', NOW - MIN), answer('1796000300.000100', '1796000300.000100'))
    ).toMatchObject({ chat: 'chat-lead' })
  })

  it('an answer with no link is taken as the same, as before', () => {
    const inY = dm('1796000400.000100', NOW - MIN, { threadTs: '1796000200.000100' })
    expect(run(inY, answer('1796000300.000100', undefined))).toMatchObject({ chat: 'chat-lead' })
  })
})

describe('router v3 T2b (5): a head the router closed by itself keeps its series', () => {
  const first = dm('1796000000.000100', NOW - 4 * MIN)
  const second = dm('1796000100.000100', NOW - 2 * MIN)
  const third = dm('1796000200.000100', NOW - MIN)

  function poll(c: PulseCore) {
    const { deps: sendFirst, sent } = wired(c)
    const synced: PulseBellInput[][] = []
    const routed: string[] = []
    const autoSent: string[] = []
    const deps = (
      drafts: HqIntakeDraft[],
      raised: Map<string, string | null>,
      handled: Set<string>,
      headRoute: HqRoute,
      closedBy: 'router' | 'owner' = 'router'
    ): HqSlackIntakeDeps => ({
      read: async (run) =>
        run({ marked: async () => ({ drafts, complete: true }), mentioned: async () => [] }),
      raised: () => raised,
      handled: () => handled,
      routerClosed: () => (closedBy === 'router' ? handled : new Set()),
      guess: async () => ({ repoId: null, project: null, summary: 'Fix the export' }),
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW,
      routerPreTrial: () => new Set(),
      route: async (draft) => (routed.push(draft.ts), headRoute),
      autoSend: async (intake) => (autoSent.push(intake.ts), true),
      sendFirst,
      seriesMs: () => 10 * MIN
    })
    return { deps, sent, synced, routed, autoSent }
  }
  const closedHead = (head: HqIntake) =>
    [
      new Map<string, string | null>([[hqIntakeKey(head), JSON.stringify(head)]]),
      new Set([hqIntakeKey(head)])
    ] as const

  it('a router-closed head gives its route: a bound thread as is, a done send to its chat', () => {
    const card = (over: Partial<HqIntake>): HqIntake => ({
      ...first,
      repoId: null,
      project: null,
      summary: 's',
      ...over
    })
    const auto = route({ auto: true, how: 'thread' })
    expect(hqRouterSeriesRoute(card({ route: auto }))).toEqual(auto)
    expect(
      hqRouterSeriesRoute(
        card({
          route: route({ sendFirst: true, how: 'question' }),
          sent: { chat: 'b', title: 'B', at: NOW, done: { at: NOW, report: 'ok' } }
        })
      )
    ).toMatchObject({ target: 'b', targetTitle: 'B', auto: false, sendFirst: true })
    expect(hqRouterSeriesRoute(card({ route: route() }))).toBeNull()
    expect(
      hqRouterSeriesRoute(card({ route: route({ auto: true, how: 'new-mark', target: 'new' }) }))
    ).toBeNull()
  })

  it('a head auto-sent and closed on an earlier poll gives its tail a card of its own on its route — no new routing', async () => {
    const c = core()
    const p = poll(c)
    const auto = route({ auto: true, how: 'thread' })
    await pollHqSlackIntake(p.deps([first], new Map(), new Set(), auto))
    expect(p.autoSent).toEqual([first.ts])
    const head = JSON.parse(p.synced[0][0].refId ?? '{}') as HqIntake
    const [raised, handled] = closedHead(head)

    // A quick read sees only the new mark: no model routing, the tail goes to the head's chat by itself.
    await pollHqSlackIntake(p.deps([second], raised, handled, route({ target: 'other' })))
    expect(p.routed).toEqual([first.ts])
    expect(p.autoSent).toEqual([first.ts, second.ts])
    const tail = p.synced[1].find((item) => item.dedupeKey === hqIntakeKey(second))
    expect(JSON.parse(tail?.refId ?? '{}').route).toMatchObject({ target: 'a', auto: true })
    expect(
      p.synced[1].find((item) => item.dedupeKey === hqIntakeKey(first))?.replaces
    ).toBeUndefined()

    // Its own card up, the next poll sends it nowhere again.
    raised.set(hqIntakeKey(second), tail?.refId ?? null)
    await pollHqSlackIntake(p.deps([second, first], raised, handled, auto))
    expect(p.autoSent).toEqual([first.ts, second.ts])
  })

  it('a head the owner skipped keeps no series even with an auto route (Codex r1)', async () => {
    const p = poll(core())
    const head: HqIntake = {
      ...first,
      repoId: null,
      project: null,
      summary: 'Fix the export',
      route: route({ auto: true, how: 'thread' })
    }
    const [raised, handled] = closedHead(head)
    await pollHqSlackIntake(p.deps([second], raised, handled, route(), 'owner'))
    expect(p.routed).toEqual([second.ts])
    expect(p.autoSent).toEqual([])
  })

  it('a tail auto-sent in the same poll as its head is recorded, so the next poll does not send it again', async () => {
    const c = core()
    const p = poll(c)
    const auto = route({ auto: true, how: 'thread' })
    await pollHqSlackIntake(p.deps([first, second], new Map(), new Set(), auto))
    // Owner 09.12: the head stays up with the chat it went to, so its tail follows it there.
    expect(p.autoSent).toEqual([first.ts])
    expect(p.sent.map((s) => [s.chat, s.card.ts])).toEqual([['a', second.ts]])
    expect(routerSendsOf(c, hqRouterLogKey(second)).map((s) => s.chat)).toEqual(['a'])

    const head = JSON.parse(p.synced[0][0].refId ?? '{}') as HqIntake
    expect(head.sent).toMatchObject({ chat: 'a', at: NOW })
    const [raised, handled] = closedHead(head)
    await pollHqSlackIntake(p.deps([first, second], raised, handled, auto))
    expect(p.sent).toHaveLength(1)
    expect(p.autoSent).toEqual([first.ts])
  })

  it('a head sent first and closed done takes its tail to its chat', async () => {
    const c = core()
    const p = poll(c)
    const head: HqIntake = {
      ...first,
      repoId: null,
      project: null,
      summary: 'Fix the export',
      route: route({ sendFirst: true, how: 'question' }),
      sent: { chat: 'a', title: 'A', at: NOW - 3 * MIN, done: { at: NOW - 2 * MIN, report: 'ok' } }
    }
    const [raised, handled] = closedHead(head)
    // Router v4 T6f: a `question` series goes on only with the tail's own anchor on the same chat.
    await pollHqSlackIntake({
      ...p.deps([third, first], raised, handled, route()),
      anchorProof: () => 'a'
    })
    expect(p.routed).toEqual([])
    expect(p.sent.map((s) => [s.chat, s.card.ts])).toEqual([['a', third.ts]])
  })

  describe("router v4 T6f (Codex S2 P1): a question series needs the tail's own proof", () => {
    const questionHead = (sent: HqIntake['sent']): HqIntake => ({
      ...first,
      repoId: null,
      project: null,
      summary: 'Fix the export',
      route: route({ sendFirst: true, how: 'question', anchor: { target: 'a', why: 'ours' } }),
      sent
    })

    it('chat B wrote to the person between the messages: the tail of a closed head is routed apart', async () => {
      const p = poll(core())
      const head = questionHead({
        chat: 'a',
        title: 'A',
        at: NOW - 3 * MIN,
        done: { at: NOW - 2 * MIN, report: 'ok' }
      })
      const [raised, handled] = closedHead(head)
      const asked: string[] = []
      await pollHqSlackIntake({
        ...p.deps([third, first], raised, handled, route()),
        anchorProof: (draft) => (asked.push(draft.ts), 'b')
      })
      expect(asked).toEqual([third.ts])
      expect(p.routed).toEqual([third.ts])
      expect(p.sent).toEqual([])
      const tail = p.synced[0].find((item) => item.dedupeKey === hqIntakeKey(third))
      expect(JSON.parse(tail?.refId ?? '{}').route).toMatchObject({ how: 'model', target: 'a' })
    })

    it('no proof at all (no anchor, no resolver) routes the tail apart too', async () => {
      const p = poll(core())
      const head = questionHead({
        chat: 'a',
        title: 'A',
        at: NOW - 3 * MIN,
        done: { at: NOW - 2 * MIN, report: 'ok' }
      })
      const [raised, handled] = closedHead(head)
      await pollHqSlackIntake(p.deps([third, first], raised, handled, route()))
      expect(p.routed).toEqual([third.ts])
      expect(p.sent).toEqual([])
    })

    it('a head still up and sent to A: a tail chat B now holds is not followed to A', async () => {
      const c = core()
      const head = questionHead({ chat: 'a', title: 'A', at: NOW - 3 * MIN })
      const raised = new Map<string, string | null>([[hqIntakeKey(head), JSON.stringify(head)]])
      const run = async (proof: string | null) => {
        const p = poll(c)
        await pollHqSlackIntake({
          ...p.deps([third, first], new Map(raised), new Set(), route()),
          anchorProof: () => proof
        })
        return p
      }
      const unproven = await run('b')
      expect(unproven.sent).toEqual([])
      expect(unproven.routed).toEqual([third.ts])
      expect(routerSendsOf(c, hqRouterLogKey(third))).toEqual([])

      // The same tail with its anchor on chat A follows the head there, unrouted.
      const proven = await run('a')
      expect(proven.sent.map((s) => [s.chat, s.card.ts])).toEqual([['a', third.ts]])
      expect(proven.routed).toEqual([])
    })

    it('two marks in one poll: a tail chat B holds is not folded into the question card sent to A (Codex r1)', async () => {
      const p = poll(core())
      const routed: string[] = []
      const headRoute = route({
        sendFirst: true,
        how: 'question',
        anchor: { target: 'a', why: 'ours' }
      })
      await pollHqSlackIntake({
        ...p.deps([first, second], new Map(), new Set(), headRoute),
        route: async (draft) => (
          routed.push(draft.ts),
          draft.ts === first.ts ? headRoute : route()
        ),
        anchorProof: () => 'b'
      })
      expect(routed).toEqual([first.ts, second.ts])
      expect(p.sent.map((s) => [s.chat, s.card.ts, s.card.more ?? []])).toEqual([
        ['a', first.ts, []]
      ])
      expect(p.synced[0].map((item) => item.dedupeKey)).toContain(hqIntakeKey(second))
    })

    it('a question card back with the owner after «не моё» keeps its tail in it (Codex r2)', async () => {
      const p = poll(core())
      const headRoute = route({
        sendFirst: true,
        how: 'question',
        anchor: { target: 'a', why: 'ours' }
      })
      const head: HqIntake = {
        ...questionHead(undefined),
        route: headRoute,
        notMine: [{ chat: 'a', title: 'A', reason: 'not mine' }]
      }
      const routed: string[] = []
      await pollHqSlackIntake({
        ...p.deps(
          [first, second],
          new Map([[hqIntakeKey(head), JSON.stringify(head)]]),
          new Set(),
          headRoute
        ),
        route: async (draft) => (routed.push(draft.ts), headRoute),
        anchorProof: () => 'b'
      })
      expect(routed).toEqual([])
      expect(p.sent).toEqual([])
      expect(p.synced.flat().map((item) => item.dedupeKey)).not.toContain(hqIntakeKey(second))
    })
  })

  it('a head the owner closed himself (no auto, not sent) leaves the tail a card of its own', async () => {
    const c = core()
    const p = poll(c)
    const head: HqIntake = {
      ...first,
      repoId: null,
      project: null,
      summary: 'Fix the export',
      route: route()
    }
    const [raised, handled] = closedHead(head)
    await pollHqSlackIntake(p.deps([second, first], raised, handled, route()))
    expect(p.routed).toEqual([second.ts])
    expect(p.sent).toEqual([])
    expect(p.synced[0].map((item) => item.dedupeKey)).toContain(hqIntakeKey(second))
  })

  it('past the series window the closed head lets the next mark be routed apart', async () => {
    const c = core()
    const p = poll(c)
    const head: HqIntake = {
      ...dm('1796000000.000100', NOW - 30 * MIN),
      repoId: null,
      project: null,
      summary: 'Fix the export',
      route: route({ auto: true, how: 'thread' })
    }
    const [raised, handled] = closedHead(head)
    await pollHqSlackIntake(p.deps([third], raised, handled, route()))
    expect(p.routed).toEqual([third.ts])
    expect(p.sent).toEqual([])
  })
})
