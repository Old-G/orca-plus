import { afterEach, describe, expect, it } from 'vitest'
import type { HqRoute } from '../../shared/hq-router'
import { hqRouteNewMark } from '../../shared/hq-router'
import { HQ_ROUTER_NOT_MINE_WINDOW_MS, hqRouterMessageRef } from '../../shared/hq-router-send-first'
import { hqIntakeBellItem, type HqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import {
  autoSentTo,
  cancelAutoOutcome,
  logChoice,
  ownerClosedAuto,
  reopenAutoOutcome,
  rewriteAutoOutcome,
  routerAutoRecords,
  routerStats,
  unmarkAutoRoute
} from '../orca-plus/pulse/pulse-router-outcomes'
import { logRoute } from '../orca-plus/pulse/pulse-router-graph'
import {
  recordRouterRefusal,
  recordRouterSend,
  routerLastSendTo,
  routerSendsOf
} from '../orca-plus/pulse/pulse-router-sends'
import { hqIntakeSentCancel, hqIntakeSentClose, hqRouterLogKey } from './hq-intake-close-route'
import { gateAndLogRoute, withSendFirst } from './hq-router-auto-gate'
import {
  followNotMine,
  sendFirstCard,
  type HqRouterFinishedTurn,
  type HqRouterSendFirstDeps
} from './hq-router-send-first'
import { pollHqSlackIntake, type HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const NOW = Date.UTC(2026, 10, 28, 9)
const open: PulseCore[] = []
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})
function core(): PulseCore {
  const c = new PulseCore(':memory:', { now: () => NOW, newId: () => 'x' })
  open.push(c)
  return c
}

const route = (extra: Partial<HqRoute> = {}): HqRoute => ({
  target: 'a',
  targetTitle: 'A',
  repoId: null,
  project: null,
  level: 'worker',
  // Why (T11): only a strong signal sends first; a model's pick waits for «Send».
  how: 'ref',
  why: 'DEV-1 in the message and the chat',
  auto: false,
  alternatives: [
    { sessionId: 'b', title: 'B', repoId: null },
    { sessionId: 'c', title: 'C', repoId: null }
  ],
  confidence: 0.6,
  model: 'Jev',
  // Router v4 T6: a `question` sends first only with the anchor on the same chat.
  anchor: { target: 'a', why: 'our message' },
  ...extra
})

function draft(ts: string, extra: Partial<HqIntakeDraft> = {}): HqIntakeDraft {
  return {
    channel: 'C0AAAAAAAAA',
    ts,
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'U1',
    venue: 'channel',
    text: 'Please fix the export',
    links: [],
    files: [],
    permalink: null,
    at: NOW - 60_000,
    ...extra
  }
}

const card = (extra: Partial<HqIntake> = {}): HqIntake => ({
  ...draft('1795000000.000100'),
  repoId: null,
  project: null,
  summary: 'Fix the export',
  route: route({ sendFirst: true }),
  ...extra
})

type Row = { auto: number; outcome: string | null; chosen: string | null; reason: string | null }
const row = (c: PulseCore, key: string): Row =>
  c.db.prepare('SELECT auto, outcome, chosen, reason FROM router_log WHERE key = ?').get(key) as Row

/** The middle zone wired to a real router log; `turns` are the chats' finished turns. */
function wired(c: PulseCore, turns: HqRouterFinishedTurn[] = [], refuse = new Set<string>()) {
  const sent: { chat: string; card: HqIntake }[] = []
  let now = NOW
  const deps: HqRouterSendFirstDeps = {
    deliver: async (chat, intake) => {
      if (refuse.has(chat)) {
        return false
      }
      sent.push({ chat, card: intake })
      return true
    },
    finishedTurns: (since) => turns.filter((turn) => turn.at >= since),
    rewriteOutcome: (key, input) => rewriteAutoOutcome(c, key, input),
    reopenOutcome: (key, reason) => reopenAutoOutcome(c, key, reason),
    unmarkAuto: (key) => unmarkAutoRoute(c, key),
    sentBefore: (key) => autoSentTo(c, key),
    ownerClosed: (key) => ownerClosedAuto(c, key),
    sends: (key) => routerSendsOf(c, key),
    recordSend: (key, chat, at) => recordRouterSend(c, key, chat, at),
    recordRefusal: (key, chat, at, reason) => recordRouterRefusal(c, key, chat, at, reason),
    lastSendTo: (chat, at) => routerLastSendTo(c, chat, at),
    candidate: () => true,
    now: () => now
  }
  return { deps, sent, tick: (ms: number) => (now += ms) }
}

const KEY = hqRouterLogKey(card())
const logged = (c: PulseCore, done: HqRoute): HqRoute =>
  gateAndLogRoute(
    done,
    {
      mark: true,
      settings: {},
      router: {
        autoRecords: (since) => routerAutoRecords(c, since),
        logRoute: (entry) => logRoute(c, entry)
      },
      key: KEY
    },
    NOW
  )

describe('router v2 T5: the middle zone', () => {
  it('a 👾 the gate did not let go is send-first, its row auto=1; 🆕, «new», a paste and the setting off are not', () => {
    const c = core()
    const done = logged(c, route({ how: 'question', autoClass: 'question' }))
    expect(done).toMatchObject({ auto: false, sendFirst: true })
    expect(row(c, KEY).auto).toBe(1)
    expect(withSendFirst(route(), true, {}).sendFirst).toBe(true)
    expect(withSendFirst(route({ target: 'new' }), true, {}).sendFirst).toBeUndefined()
    expect(withSendFirst(hqRouteNewMark(), true, {}).sendFirst).toBeUndefined()
    expect(withSendFirst(route(), false, {}).sendFirst).toBeUndefined()
    expect(withSendFirst(route(), true, { hqRouterSendFirst: false }).sendFirst).toBeUndefined()
    expect(withSendFirst(route({ auto: true }), true, {}).sendFirst).toBeUndefined()
    // T11 (owner 04.12): only thread, question and ref send first; a guess waits for «Send».
    for (const how of ['thread', 'question', 'ref'] as const) {
      expect(withSendFirst(route({ how }), true, {}).sendFirst).toBe(true)
    }
    for (const how of ['model', 'fallback', 'topic', 'topics', 'crumb', 'none'] as const) {
      expect(withSendFirst(route({ how }), true, {}).sendFirst).toBeUndefined()
    }
  })

  it('sends to №1 with «check first» and writes outcome auto; a chat that cannot take it leaves the card waiting', async () => {
    const c = core()
    logged(c, route())
    const { deps, sent } = wired(c)
    const out = await sendFirstCard(card(), deps)
    expect(sent.map((s) => s.chat)).toEqual(['a'])
    expect(out.sent).toEqual({ chat: 'a', title: 'A', at: NOW })
    expect(row(c, KEY)).toMatchObject({
      auto: 1,
      outcome: 'sent-first',
      chosen: 'a',
      reason: 'send-first'
    })
    // A poll that sent but never saved its card sends nothing the second time.
    expect((await sendFirstCard(card(), deps)).sent).toMatchObject({ chat: 'a', title: 'A' })
    expect(sent).toHaveLength(1)

    const c2 = core()
    logged(c2, route())
    const failed = await sendFirstCard(card(), wired(c2, [], new Set(['a'])).deps)
    expect(failed.sent).toBeUndefined()
    expect(failed.route?.sendFirst).toBe(false)
    expect(row(c2, KEY)).toMatchObject({ auto: 0, outcome: null })
  })

  it('«не моё» from №1 passes it to №2 and rewrites the outcome; a second «не моё» gives the card back', async () => {
    const c = core()
    logged(c, route())
    const turns: HqRouterFinishedTurn[] = []
    const { deps, sent, tick } = wired(c, turns)
    let current = await sendFirstCard(card(), deps)
    // The chat's own turn that ended after the send, and an older «не моё», change nothing.
    turns.push({ chat: 'a', at: NOW - 1, text: 'не моё: old' })
    turns.push({ chat: 'a', at: NOW + 1_000, text: 'Done with the migration.' })
    expect((await followNotMine(new Map([['k', current]]), deps)).size).toBe(0)

    tick(60_000)
    turns.push({ chat: 'a', at: NOW + 30_000, text: 'не моё: это про биллинг, я в экспорте' })
    current = (await followNotMine(new Map([['k', current]]), deps)).get('k') as HqIntake
    expect(sent.map((s) => s.chat)).toEqual(['a', 'b'])
    expect(current.sent).toEqual({ chat: 'b', title: 'B', at: NOW + 60_000 })
    expect(current.notMine).toEqual([
      { chat: 'a', title: 'A', reason: 'это про биллинг, я в экспорте' }
    ])
    expect(row(c, KEY)).toMatchObject({ outcome: 'other', chosen: 'b', reason: 'not-mine' })

    turns.push({ chat: 'b', at: NOW + 90_000, text: 'Не моё — другой репо' })
    current = (await followNotMine(new Map([['k', current]]), deps)).get('k') as HqIntake
    expect(sent).toHaveLength(2)
    expect(current.sent).toBeUndefined()
    expect(current.notMine?.map((no) => no.chat)).toEqual(['a', 'b'])
    expect(row(c, KEY)).toMatchObject({ outcome: null, chosen: null, reason: 'not-mine-twice' })
    // The owner's «Send» on the card that came back writes the outcome as any card's.
    logChoice(c, KEY, 'c', NOW + 120_000)
    expect(row(c, KEY)).toMatchObject({ outcome: 'other', chosen: 'c', reason: 'not-mine-twice' })
  })

  it('a «не моё» naming this message by #ref passes it on however late it came (Codex 03.12)', async () => {
    const c = core()
    logged(c, route())
    const turns: HqRouterFinishedTurn[] = []
    const { deps, sent, tick } = wired(c, turns)
    const current = await sendFirstCard(card(), deps)
    const late = HQ_ROUTER_NOT_MINE_WINDOW_MS + 60_000
    tick(late + 1_000)
    // A late refusal without a ref is not this message's; one naming its #ref is.
    turns.push({ chat: 'a', at: NOW + late, text: 'не моё' })
    expect((await followNotMine(new Map([['k', current]]), deps)).size).toBe(0)
    turns.push({
      chat: 'a',
      at: NOW + late + 500,
      text: `не моё: #${hqRouterMessageRef(KEY)} — не мой репо`
    })
    const moved = (await followNotMine(new Map([['k', current]]), deps)).get('k')
    expect(sent.map((s) => s.chat)).toEqual(['a', 'b'])
    expect(moved?.sent?.chat).toBe('b')
  })

  it('a «не моё» naming a follow-up the chat got on its own moves the whole card on (Codex 03.12)', async () => {
    const c = core()
    logged(c, route())
    const turns: HqRouterFinishedTurn[] = []
    const { deps, sent, tick } = wired(c, turns)
    const head = await sendFirstCard(card(), deps)
    const followTs = '1795000060.000100'
    // The series follow-up went to the same chat with its own #ref, then was folded into the head.
    const followKey = hqRouterLogKey({ channel: head.channel, ts: followTs })
    deps.recordSend(followKey, 'a', NOW + 1_000)
    const current = { ...head, more: [followTs] }
    tick(60_000)
    turns.push({ chat: 'a', at: NOW + 30_000, text: `не моё: #${hqRouterMessageRef(followKey)}` })
    const moved = (await followNotMine(new Map([['k', current]]), deps)).get('k')
    expect(sent.map((s) => s.chat)).toEqual(['a', 'b'])
    expect(moved?.sent?.chat).toBe('b')
    // The declined follow-up's own send is refused too, so it is not «Already in work» there.
    expect(routerSendsOf(c, followKey).map((send) => send.refusedAt !== null)).toEqual([true])
  })

  it('every folded follow-up a chat refused is refused, the head moves on once (Codex 03.12 r2)', async () => {
    const c = core()
    logged(c, route())
    const turns: HqRouterFinishedTurn[] = []
    const { deps, sent, tick } = wired(c, turns)
    const head = await sendFirstCard(card(), deps)
    const follows = ['1795000060.000100', '1795000070.000100']
    const followKeys = follows.map((ts) => hqRouterLogKey({ channel: head.channel, ts }))
    for (const followKey of followKeys) {
      deps.recordSend(followKey, 'a', NOW + 1_000)
    }
    const current = { ...head, more: follows }
    tick(60_000)
    // Two turns, each refusing its own follow-up.
    turns.push({
      chat: 'a',
      at: NOW + 30_000,
      text: `не моё: #${hqRouterMessageRef(followKeys[0])}`
    })
    turns.push({
      chat: 'a',
      at: NOW + 40_000,
      text: `не моё: #${hqRouterMessageRef(followKeys[1])}`
    })
    const moved = (await followNotMine(new Map([['k', current]]), deps)).get('k')
    expect(sent.map((s) => s.chat)).toEqual(['a', 'b'])
    expect(moved?.sent?.chat).toBe('b')
    // Each follow-up keeps the turn that refused it (Codex 03.12 r3).
    expect(followKeys.map((followKey) => routerSendsOf(c, followKey)[0]?.refusedAt)).toEqual([
      NOW + 30_000,
      NOW + 40_000
    ])
  })

  it('a follow-up the first chat refuses after the head moved on is refused there too (Codex 04.12)', async () => {
    const c = core()
    logged(c, route())
    const turns: HqRouterFinishedTurn[] = []
    const { deps, tick } = wired(c, turns)
    const head = await sendFirstCard(card(), deps)
    const follows = ['1795000060.000100', '1795000070.000100']
    const followKeys = follows.map((ts) => hqRouterLogKey({ channel: head.channel, ts }))
    for (const followKey of followKeys) {
      deps.recordSend(followKey, 'a', NOW + 1_000)
    }
    tick(60_000)
    turns.push({
      chat: 'a',
      at: NOW + 30_000,
      text: `не моё: #${hqRouterMessageRef(followKeys[0])}`
    })
    const moved = (await followNotMine(new Map([['k', { ...head, more: follows }]]), deps)).get('k')
    expect(moved?.sent?.chat).toBe('b')
    // The next poll: the first chat refuses the second follow-up; the head stays with the runner-up.
    tick(60_000)
    turns.push({
      chat: 'a',
      at: NOW + 90_000,
      text: `не моё: #${hqRouterMessageRef(followKeys[1])}`
    })
    await followNotMine(new Map([['k', moved!]]), deps)
    expect(routerSendsOf(c, followKeys[1])[0]?.refusedAt).toBe(NOW + 90_000)
    expect(routerSendsOf(c, hqRouterLogKey(head)).map((send) => send.chat)).toEqual(['a', 'b'])
    expect(routerSendsOf(c, hqRouterLogKey(head))[1]?.refusedAt).toBeNull()
  })

  it('with no runner-up left the first «не моё» gives the card back', async () => {
    const c = core()
    logged(c, route({ alternatives: [] }))
    const turns: HqRouterFinishedTurn[] = [{ chat: 'a', at: NOW + 5, text: 'не моё' }]
    const { deps, sent } = wired(c, turns)
    const first = await sendFirstCard(
      card({ route: route({ sendFirst: true, alternatives: [] }) }),
      deps
    )
    const back = (await followNotMine(new Map([['k', first]]), deps)).get('k')
    expect(sent).toHaveLength(1)
    expect(back?.sent).toBeUndefined()
    expect(row(c, KEY)).toMatchObject({ outcome: null, reason: 'not-mine-no-next' })
  })

  it('«Wrong chat»: the owner’s chat gets it, the chat that had it is told to ignore it, the outcome is his chat', async () => {
    const c = core()
    logged(c, route())
    const { deps } = wired(c)
    const sentCard = await sendFirstCard(card(), deps)
    const told: { chat: string; prompt: string }[] = []
    const close = (chat: string, intake = sentCard) =>
      hqIntakeSentClose(intake, chat, {
        deliver: async (to, prompt) => (told.push({ chat: to, prompt }), true),
        rewriteOutcome: (key, input) => rewriteAutoOutcome(c, key, input),
        now: NOW + 5_000
      })
    expect(await close('c')).toBe('wrong')
    expect(told).toHaveLength(1)
    expect(told[0].chat).toBe('a')
    expect(told[0].prompt).toContain('ignore the message')
    expect(row(c, KEY)).toMatchObject({ outcome: 'other', chosen: 'c', reason: 'wrong-chat' })
    // «OK» is his word that the router's chat was right; a card the router never sent is not touched.
    expect(await close('a')).toBe('ok')
    expect(told).toHaveLength(1)
    expect(row(c, KEY)).toMatchObject({ outcome: 'sent', chosen: 'a', reason: 'ok' })
    expect(await close('c', card())).toBeNull()
    expect(told).toHaveLength(1)
  })

  it('«Cancel»: the chat that has it is told not to do it, the outcome is `cancelled`, the router learns nothing', async () => {
    const c = core()
    logged(c, route({ how: 'question', autoClass: 'question' }))
    const { deps } = wired(c)
    const sentCard = await sendFirstCard(card(), deps)
    const told: { chat: string; prompt: string }[] = []
    const cancel = (ok: boolean, intake = sentCard) =>
      hqIntakeSentCancel(intake, {
        deliver: async (to, prompt) => (told.push({ chat: to, prompt }), ok),
        cancelOutcome: (key, at) => cancelAutoOutcome(c, key, at),
        now: NOW + 5_000
      })
    // A chat that could not take the turn: nothing is written, the card stays open for a retry.
    expect(await cancel(false)).toBe('undelivered')
    expect(row(c, KEY)).toMatchObject({ outcome: 'sent-first' })
    told.length = 0
    expect(await cancel(true)).toBe('cancelled')
    expect(told).toHaveLength(1)
    expect(told[0].chat).toBe('a')
    expect(told[0].prompt).toContain('CANCELLED')
    expect(told[0].prompt).toContain('stop now')
    // Not «sent», not «other»: no chat is credited or blamed.
    expect(row(c, KEY)).toMatchObject({
      outcome: 'cancelled',
      reason: 'cancelled',
      chosen: null
    })
    expect(routerAutoRecords(c, 0).get('question')).toBeUndefined()
    const stats = routerStats(c, 0).find((entry) => entry.how === 'question')
    expect(stats).toMatchObject({ n: 0, chatRight: 0, skipped: 1 })
    // A card the router never sent has nothing to cancel.
    expect(await cancel(true, card())).toBeNull()
    expect(told).toHaveLength(1)
  })

  it('the T4 gate counts only the owner’s word: a send-first or a runner-up is not proof, «OK» and «Wrong chat» are', async () => {
    const c = core()
    const records = () => routerAutoRecords(c, 0).get('question')
    const send = async (key: string) => {
      gateAndLogRoute(
        route({ how: 'question', autoClass: 'question' }),
        {
          mark: true,
          settings: {},
          router: {
            autoRecords: (since) => routerAutoRecords(c, since),
            logRoute: (entry) => logRoute(c, entry)
          },
          key
        },
        NOW
      )
      return sendFirstCard({ ...card(), ts: key.split(':')[2] }, wired(c).deps)
    }
    const owner = (key: string, chosen: string, reason: string) =>
      rewriteAutoOutcome(c, key, { chosen, at: NOW, reason, by: 'owner' })
    for (let i = 0; i < 3; i++) {
      await send(`slack:C0AAAAAAAAA:1795000001.00000${i}`)
    }
    expect(records()).toBeUndefined()
    rewriteAutoOutcome(c, 'slack:C0AAAAAAAAA:1795000001.000001', {
      chosen: 'b',
      at: NOW,
      reason: 'not-mine',
      by: 'router'
    })
    expect(records()).toEqual({ n: 1, right: 0 })
    owner('slack:C0AAAAAAAAA:1795000001.000000', 'a', 'ok')
    owner('slack:C0AAAAAAAAA:1795000001.000002', 'c', 'wrong-chat')
    expect(records()).toEqual({ n: 3, right: 1 })
  })

  it('poll: a 👾 in the middle zone goes to №1 and its card stays up; «не моё» moves it in place; nothing goes to Slack', async () => {
    const c = core()
    const turns: HqRouterFinishedTurn[] = []
    const { deps: sendFirst, sent, tick } = wired(c, turns)
    const marked = draft('1795000000.000100')
    const synced: PulseBellInput[][] = []
    const settled: string[] = []
    const autoSent: string[] = []
    const poll = (raised: Map<string, string | null>): HqSlackIntakeDeps => ({
      read: async (run) =>
        run({
          marked: async () => ({ drafts: [marked], complete: true }),
          mentioned: async () => []
        }),
      raised: () => raised,
      guess: async () => ({ repoId: null, project: null, summary: 'Fix the export' }),
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW,
      routerPreTrial: () => new Set(),
      route: async () => logged(c, route()),
      autoSend: async (intake) => (autoSent.push(intake.ts), true),
      settle: (key) => void settled.push(key),
      sendFirst
    })
    await pollHqSlackIntake(poll(new Map()))
    expect(sent.map((s) => s.chat)).toEqual(['a'])
    expect(autoSent).toEqual([])
    expect(settled).toEqual([])
    const [item] = synced[0]
    expect(item.body).toContain('→ sent to «A» · Wrong chat?')
    expect(JSON.parse(item.refId ?? '{}').sent).toMatchObject({ chat: 'a' })

    // Next poll: the card is up; chat A answered «не моё» — B gets it, the card rewrites itself.
    tick(60_000)
    turns.push({ chat: 'a', at: NOW + 10_000, text: 'не моё: не мой проект' })
    await pollHqSlackIntake(poll(new Map([[item.dedupeKey, item.refId ?? null]])))
    expect(sent.map((s) => s.chat)).toEqual(['a', 'b'])
    const moved = synced[1][0]
    expect(moved.replaces).toBe(item.dedupeKey)
    expect(JSON.parse(moved.refId ?? '{}').sent).toMatchObject({ chat: 'b' })
    expect(hqIntakeBellItem(JSON.parse(moved.refId ?? '{}')).body).toContain('sent to «B»')
    // Only agent chats were written to; the card never closed by itself.
    expect(settled).toEqual([])
  })

  it('poll: a thread sent by itself stays up as «sent to A» — done in place, never settled before the OK (owner 09.12)', async () => {
    const c = core()
    const turns: HqRouterFinishedTurn[] = []
    const { deps: sendFirst, sent, tick } = wired(c, turns)
    const marked = draft('1795000000.000100')
    const synced: PulseBellInput[][] = []
    const settled: string[] = []
    const autoSent: string[] = []
    const poll = (raised: Map<string, string | null>): HqSlackIntakeDeps => ({
      read: async (run) =>
        run({
          marked: async () => ({ drafts: [marked], complete: true }),
          mentioned: async () => []
        }),
      raised: () => raised,
      guess: async () => ({ repoId: null, project: null, summary: 'Fix the export' }),
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW,
      routerPreTrial: () => new Set(),
      route: async () => route({ auto: true, how: 'thread', sendFirst: false }),
      autoSend: async (intake) => (autoSent.push(intake.ts), true),
      settle: (key) => void settled.push(key),
      sendFirst
    })
    await pollHqSlackIntake(poll(new Map()))
    expect(autoSent).toEqual([marked.ts])
    expect(sent).toEqual([])
    expect(settled).toEqual([])
    const [item] = synced[0]
    expect(JSON.parse(item.refId ?? '{}').sent).toMatchObject({ chat: 'a', title: 'A', at: NOW })

    // Next poll: the card is up and A finished its turn on it — «done» in place, still up, nothing sent again.
    tick(15 * 60_000)
    turns.push({ chat: 'a', at: NOW + 30_000, text: 'Fixed the export.' })
    await pollHqSlackIntake(poll(new Map([[item.dedupeKey, item.refId ?? null]])))
    expect(autoSent).toEqual([marked.ts])
    expect(sent).toEqual([])
    const done = synced[1].find((entry) => entry.dedupeKey === item.dedupeKey)
    expect(JSON.parse(done?.refId ?? '{}').sent?.done).toMatchObject({ at: NOW + 30_000 })
    expect(settled).toEqual([])
  })

  it("poll: a thread sent by itself stays up when its message is then read as a person's answer", async () => {
    const c = core()
    const { deps: sendFirst } = wired(c)
    const marked = draft('1795000000.000100')
    const synced: PulseBellInput[][] = []
    const autoSent: string[] = []
    const passed: string[] = []
    const poll = (raised: Map<string, string | null>, answer: boolean): HqSlackIntakeDeps => ({
      read: async (run) =>
        run({
          marked: async () => ({ drafts: [marked], complete: true }),
          mentioned: async () => []
        }),
      raised: () => raised,
      answers: () =>
        answer
          ? [
              {
                channel: marked.channel,
                authorSlackId: null,
                at: NOW,
                ts: marked.ts,
                waitingId: 'w1'
              }
            ]
          : [],
      passAnswer: async (waitingId) => (passed.push(waitingId), 'passed'),
      guess: async () => ({ repoId: null, project: null, summary: 'Fix the export' }),
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW,
      routerPreTrial: () => new Set(),
      route: async () => route({ auto: true, how: 'thread', sendFirst: false }),
      autoSend: async (intake) => (autoSent.push(intake.ts), true),
      settle: () => undefined,
      sendFirst
    })
    await pollHqSlackIntake(poll(new Map(), false))
    const [item] = synced[0]
    await pollHqSlackIntake(poll(new Map([[item.dedupeKey, item.refId ?? null]]), true))
    expect(autoSent).toEqual([marked.ts])
    expect(synced[1].map((entry) => entry.dedupeKey)).toContain(item.dedupeKey)
  })

  it('poll: a send-first card its chat finished still closes by itself (A5, 03.12)', async () => {
    const c = core()
    const turns: HqRouterFinishedTurn[] = []
    const { deps: sendFirst, sent, tick } = wired(c, turns)
    const marked = draft('1795000000.000100')
    const synced: PulseBellInput[][] = []
    const settled: string[] = []
    const poll = (raised: Map<string, string | null>): HqSlackIntakeDeps => ({
      read: async (run) =>
        run({
          marked: async () => ({ drafts: [marked], complete: true }),
          mentioned: async () => []
        }),
      raised: () => raised,
      guess: async () => ({ repoId: null, project: null, summary: 'Fix the export' }),
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW,
      routerPreTrial: () => new Set(),
      route: async () => logged(c, route()),
      autoSend: async () => true,
      settle: (key) => void settled.push(key),
      sendFirst
    })
    await pollHqSlackIntake(poll(new Map()))
    expect(sent.map((s) => s.chat)).toEqual(['a'])
    const [item] = synced[0]
    tick(15 * 60_000)
    turns.push({ chat: 'a', at: NOW + 30_000, text: 'Fixed the export.' })
    await pollHqSlackIntake(poll(new Map([[item.dedupeKey, item.refId ?? null]])))
    expect(settled).toEqual([item.dedupeKey])
  })

  it('poll: a card a chat took by itself (answer/reply) stays up with no 👾 and never closes by itself on done (owner 10.12)', async () => {
    const c = core()
    const turns: HqRouterFinishedTurn[] = []
    const { deps: sendFirst, sent, tick } = wired(c, turns)
    const taken: HqIntake = {
      ...draft('1795000000.000100'),
      repoId: null,
      project: null,
      summary: 'Fix the export',
      sent: { chat: 'a', title: 'A', at: NOW },
      aiVia: 'answer'
    }
    const item = hqIntakeBellItem(taken)
    const synced: PulseBellInput[][] = []
    const settled: string[] = []
    const autoSent: string[] = []
    let handled = new Set<string>()
    const poll = (): HqSlackIntakeDeps => ({
      read: async (run) =>
        run({ marked: async () => ({ drafts: [], complete: true }), mentioned: async () => [] }),
      raised: () => new Map([[item.dedupeKey, item.refId ?? null]]),
      handled: () => handled,
      guess: async () => ({ repoId: null, project: null, summary: 'Fix the export' }),
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW + 15 * 60_000,
      routerPreTrial: () => new Set(),
      route: async () => route(),
      autoSend: async (intake) => (autoSent.push(intake.ts), true),
      settle: (key) => void settled.push(key),
      sendFirst
    })
    tick(15 * 60_000)
    turns.push({ chat: 'a', at: NOW + 30_000, text: 'Passed it on.' })
    await pollHqSlackIntake(poll())
    expect(synced[0].map((entry) => entry.dedupeKey)).toContain(item.dedupeKey)
    expect(settled).toEqual([])
    expect(sent).toEqual([])
    expect(autoSent).toEqual([])
    // Closed by the owner: it does not come back.
    handled = new Set([item.dedupeKey])
    await pollHqSlackIntake(poll())
    expect(synced[1].map((entry) => entry.dedupeKey)).not.toContain(item.dedupeKey)
  })

  it('poll: a new 👾 in the thread of a card a chat took by itself is routed itself, not sent on to that chat (Codex 10.12)', async () => {
    const c = core()
    const { deps: sendFirst, sent } = wired(c)
    const taken: HqIntake = {
      ...draft('1795000000.000100'),
      repoId: null,
      project: null,
      summary: 'Fix the export',
      sent: { chat: 'a', title: 'A', at: NOW },
      aiVia: 'reply'
    }
    const item = hqIntakeBellItem(taken)
    const reply = draft('1795000100.000100', { threadTs: '1795000000.000100' })
    const synced: PulseBellInput[][] = []
    const autoSent: string[] = []
    const routed: string[] = []
    await pollHqSlackIntake({
      read: async (run) =>
        run({
          marked: async () => ({ drafts: [reply], complete: true }),
          mentioned: async () => []
        }),
      raised: () => new Map([[item.dedupeKey, item.refId ?? null]]),
      guess: async () => ({ repoId: null, project: null, summary: 'Fix the export' }),
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW + 60_000,
      routerPreTrial: () => new Set(),
      route: async (intake) => (routed.push(intake.ts), route({ sendFirst: false })),
      autoSend: async (intake) => (autoSent.push(intake.ts), true),
      settle: () => undefined,
      sendFirst
    })
    expect(autoSent).toEqual([])
    expect(sent).toEqual([])
    expect(routed).toEqual([reply.ts])
    const keys = synced[0].map((entry) => entry.dedupeKey)
    expect(keys).toContain(item.dedupeKey)
    expect(keys).toHaveLength(2)
  })
})
