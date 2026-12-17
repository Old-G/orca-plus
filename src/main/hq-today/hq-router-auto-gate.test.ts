import { afterEach, describe, expect, it } from 'vitest'
import type { HqRoute, HqRouterChat } from '../../shared/hq-router'
import { hqRouteNewMark } from '../../shared/hq-router'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { logRoute } from '../orca-plus/pulse/pulse-router-graph'
import { logChoice, logOutcome, routerAutoRecords } from '../orca-plus/pulse/pulse-router-outcomes'
import { routeHqIntake, type HqRouterDeps } from './hq-router'
import {
  anchorProofTarget,
  gateAndLogRoute,
  withAutoGate,
  withSendFirst
} from './hq-router-auto-gate'
import { hqRouterSeriesRoute } from './hq-router-taken'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const DAY = 24 * 60 * 60_000
const NOW = 100 * DAY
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
const router = (c: PulseCore) => ({ autoRecords: (since: number) => routerAutoRecords(c, since) })

let seq = 0
/** `count` cards of a class the owner sent to the offered chat (or, past `right`, to another one). */
function decided(c: PulseCore, autoClass: string, count: number, right = count, at = NOW - DAY) {
  for (let i = 0; i < count; i++) {
    const key = `${autoClass}:${(seq += 1)}`
    logRoute(c, { key, at, how: 'x', target: 'a', top: ['a'], auto: false, autoClass })
    logChoice(c, key, i < right ? 'a' : 'b', at + 1)
  }
}

const route = (extra: Partial<HqRoute> = {}): HqRoute => ({
  target: 'a',
  targetTitle: 'A',
  repoId: null,
  project: null,
  level: 'worker',
  how: 'question',
  why: 'x',
  auto: false,
  autoClass: 'question',
  alternatives: [],
  confidence: null,
  model: null,
  // Router v4 T6: a `question` route sends by itself only with the anchor on the same chat.
  anchor: { target: 'a', why: 'our message' },
  ...extra
})

describe('router v4 T6: a question needs the anchor', () => {
  it('keeps a manual check even after a class qualifies for automatic delivery', () => {
    const c = core()
    decided(c, 'thread-choice', 30)
    const choice = route({
      how: 'thread',
      autoClass: 'thread-choice',
      askFirst: true,
      sendFirst: true
    })
    const gated = withSendFirst(withAutoGate(choice, {}, router(c), NOW), true, {})
    expect(gated.auto).toBe(false)
    expect(gated.sendFirst).not.toBe(true)
  })

  it('requires a choice if a thread points to a different chat from the current anchor', () => {
    const c = core()
    decided(c, 'thread-choice', 30)
    const conflict = route({
      how: 'thread',
      autoClass: 'thread-choice',
      anchor: { target: 'b', why: 'handover' }
    })
    const gated = withSendFirst(withAutoGate(conflict, {}, router(c), NOW), true, {})
    expect(gated).toMatchObject({ askFirst: true, auto: false })
    expect(gated.sendFirst).not.toBe(true)
  })

  it('sends by itself only when the anchor names the same chat; otherwise a card with the hint', () => {
    const c = core()
    decided(c, 'question', 30)
    expect(withAutoGate(route(), {}, router(c), NOW).auto).toBe(true)
    for (const anchor of [
      undefined,
      { target: null, why: 'no-anchor' },
      { target: 'b', why: 'x' }
    ]) {
      const gated = withAutoGate(route({ anchor }), {}, router(c), NOW)
      expect(gated).toMatchObject({ auto: false, askFirst: true, target: 'a' })
      expect(gated.why).toContain('check:')
      expect(withSendFirst(gated, true, {}).sendFirst).toBeUndefined()
    }
    // The middle zone too: a question with no anchor is never sent before «Send».
    expect(withSendFirst(route({ anchor: undefined }), true, {}).sendFirst).toBeUndefined()
    expect(withSendFirst(route(), true, {}).sendFirst).toBe(true)
    // Other strong classes are not asked for an anchor.
    expect(withSendFirst(route({ how: 'ref', anchor: undefined }), true, {}).sendFirst).toBe(true)
  })
})

describe('router v2 T4: the auto gate', () => {
  it('a class below n 30 waits on «Send»; at 30 of 30 right it goes by itself', () => {
    const c = core()
    decided(c, 'question', 29)
    expect(withAutoGate(route(), {}, router(c), NOW).auto).toBe(false)
    decided(c, 'question', 1)
    expect(withAutoGate(route(), {}, router(c), NOW).auto).toBe(true)
    // Another class has no record of its own.
    expect(withAutoGate(route({ autoClass: 'topic' }), {}, router(c), NOW).auto).toBe(false)
  })

  it('T11: a weak route (topic, crumb) never sends by itself, whatever its class record', () => {
    const c = core()
    decided(c, 'topic', 30)
    decided(c, 'work-crumb', 30)
    expect(withAutoGate(route({ how: 'topic', autoClass: 'topic' }), {}, router(c), NOW).auto).toBe(
      false
    )
    expect(
      withAutoGate(route({ how: 'crumb', autoClass: 'work-crumb' }), {}, router(c), NOW).auto
    ).toBe(false)
  })

  it('T11: a legacy head auto-sent by a weak route leaves its series nothing to inherit (Codex r2)', () => {
    expect(hqRouterSeriesRoute({ route: route({ auto: true, how: 'topic' }) })).toBeNull()
    expect(hqRouterSeriesRoute({ route: route({ auto: true, how: 'crumb' }) })).toBeNull()
    expect(hqRouterSeriesRoute({ route: route({ auto: true, how: 'ref' }) })).not.toBeNull()
  })

  it('T11: a weak head that was sent and done hands its series nothing either (Codex r3)', () => {
    const sent = { chat: 'chat-a', title: null, at: 1, done: { at: 2, report: '' } }
    expect(
      hqRouterSeriesRoute({ route: route({ how: 'thread', askFirst: true }), sent })
    ).toBeNull()
    expect(hqRouterSeriesRoute({ route: route({ how: 'thread', manual: true }), sent })).toBeNull()
    expect(hqRouterSeriesRoute({ route: route({ how: 'topic' }), sent })).toBeNull()
    expect(hqRouterSeriesRoute({ route: route({ how: 'crumb' }), sent })).toBeNull()
    expect(hqRouterSeriesRoute({ route: route({ how: 'ref' }), sent })).toMatchObject({
      target: 'chat-a',
      sendFirst: true
    })
  })

  it('below 98% right stays on «Send»; the settings move the bar', () => {
    const c = core()
    decided(c, 'single-ref', 30, 29)
    expect(withAutoGate(route({ autoClass: 'single-ref' }), {}, router(c), NOW).auto).toBe(false)
    const lower = { hqRouterAuto: { minRight: 0.95 } }
    expect(withAutoGate(route({ autoClass: 'single-ref' }), lower, router(c), NOW).auto).toBe(true)
    const higherN = { hqRouterAuto: { minN: 40, minRight: 0.95 } }
    expect(withAutoGate(route({ autoClass: 'single-ref' }), higherN, router(c), NOW).auto).toBe(
      false
    )
  })

  it('counts only the window, and not skipped, gone or open cards', () => {
    const c = core()
    decided(c, 'question', 30, 30, NOW - 31 * DAY)
    expect(withAutoGate(route({ autoClass: 'question' }), {}, router(c), NOW).auto).toBe(false)
    for (let i = 0; i < 40; i++) {
      logRoute(c, {
        key: `s${i}`,
        at: NOW - DAY,
        how: 'question',
        target: 'a',
        top: ['a'],
        auto: false,
        autoClass: 'question'
      })
      if (i % 2 === 0) {
        logOutcome(c, `s${i}`, { outcome: i % 4 === 0 ? 'skipped' : 'gone', at: NOW })
      }
    }
    expect(routerAutoRecords(c, NOW - 30 * DAY).get('question')).toBeUndefined()
    // A week's window from the settings drops the old ones too.
    decided(c, 'question', 30, 30, NOW - 10 * DAY)
    expect(withAutoGate(route({ autoClass: 'question' }), {}, router(c), NOW).auto).toBe(true)
    expect(
      withAutoGate(route({ autoClass: 'question' }), { hqRouterAuto: { days: 7 } }, router(c), NOW)
        .auto
    ).toBe(false)
  })

  it('a card the class sent by itself counts as right; one sent elsewhere counts as wrong', () => {
    const c = core()
    for (let i = 0; i < 30; i++) {
      logRoute(c, {
        key: `a${i}`,
        at: NOW - DAY,
        how: 'thread',
        target: 'a',
        top: ['a'],
        auto: true,
        autoClass: 'thread-choice'
      })
      logOutcome(c, `a${i}`, { outcome: 'auto', at: NOW, chosen: 'a' })
    }
    expect(routerAutoRecords(c, 0).get('thread-choice')).toEqual({ n: 30, right: 30 })
    decided(c, 'thread-choice', 1, 0)
    expect(routerAutoRecords(c, 0).get('thread-choice')).toEqual({ n: 31, right: 30 })
    expect(withAutoGate(route({ autoClass: 'thread-choice' }), {}, router(c), NOW).auto).toBe(false)
  })

  it('a model pick and a route to «new» never go by itself; 🆕 keeps its own send', () => {
    const c = core()
    decided(c, 'question', 30)
    expect(
      withAutoGate(route({ how: 'model', autoClass: null, auto: true }), {}, router(c), NOW).auto
    ).toBe(false)
    expect(withAutoGate(route({ target: 'new' }), {}, router(c), NOW).auto).toBe(false)
    expect(withAutoGate(hqRouteNewMark(), {}, router(c), NOW).auto).toBe(true)
  })

  it('👾 on an answer to our open question goes to the waiting chat — by itself once the class is proved', async () => {
    const c = core()
    const chat = (id: string): HqRouterChat => ({
      sessionId: id,
      title: `Chat ${id}`,
      project: 'acme',
      repoId: 'repo',
      role: 'worker',
      leadId: null,
      taskRef: null,
      lastReport: null,
      waitsOnAuthor: [],
      lastActivityAt: NOW - 1_000
    })
    const draft: HqIntakeDraft = {
      channel: 'C1',
      ts: '200.000001',
      threadTs: null,
      author: 'Ann',
      authorSlackId: 'U1',
      venue: 'channel',
      text: 'Yes, the export is ready',
      links: [],
      files: [],
      permalink: null,
      at: NOW
    }
    const deps: HqRouterDeps = {
      chats: () => [chat('a'), chat('waiting'), chat('b')],
      crumb: () => null,
      boundChat: () => null,
      history: () => [],
      waitsOn: () => new Map([['waiting', ['Is the export ready?']]]),
      jev: null,
      fallback: async () => ({ ok: false, error: 'off' }),
      now: () => NOW
    }
    const routed = await routeHqIntake(draft, deps)
    expect(routed).toMatchObject({ target: 'waiting', how: 'question', autoClass: 'question' })
    expect(withAutoGate(routed, {}, router(c), NOW).auto).toBe(false)
    decided(c, 'question', 30)
    // T6: the class's record alone is not enough — the anchor must name the same chat.
    expect(withAutoGate(routed, {}, router(c), NOW).auto).toBe(false)
    const anchored = { ...routed, anchor: { target: 'waiting', why: 'our message' } }
    expect(withAutoGate(anchored, {}, router(c), NOW)).toMatchObject({
      target: 'waiting',
      auto: true
    })
  })

  it('rows with no class (made before T4) count for none', () => {
    const c = core()
    for (let i = 0; i < 40; i++) {
      logRoute(c, {
        key: `old${i}`,
        at: NOW - DAY,
        how: 'question',
        target: 'a',
        top: ['a'],
        auto: false
      })
      logChoice(c, `old${i}`, 'a', NOW - DAY + 1)
    }
    expect(routerAutoRecords(c, 0).size).toBe(0)
    expect(withAutoGate(route(), {}, router(c), NOW).auto).toBe(false)
  })

  it('only a 👾 passes the gate; its route replaces the mention card’s line while the card is open', () => {
    const c = core()
    decided(c, 'question', 30)
    const log = {
      ...router(c),
      logRoute: (entry: Parameters<typeof logRoute>[1]) => logRoute(c, entry)
    }
    const base = { settings: {}, router: log }
    // A To work card / pasted link: never by itself, even for a proved class.
    expect(
      gateAndLogRoute(route({ auto: true }), { ...base, mark: false, key: 'k' }, NOW).auto
    ).toBe(false)
    const row = () =>
      c.db.prepare("SELECT how, auto, auto_class FROM router_log WHERE key = 'k'").get()
    expect(row()).toEqual({ how: 'question', auto: 0, auto_class: 'question' })
    // The 👾 on the same message: its route and send are what the log keeps.
    const marked = gateAndLogRoute(
      route({ how: 'ref', autoClass: 'question' }),
      { ...base, mark: true, key: 'k' },
      NOW
    )
    expect(marked.auto).toBe(true)
    expect(row()).toEqual({ how: 'ref', auto: 1, auto_class: 'question' })
    // A decided card keeps its line.
    logChoice(c, 'k', 'a', NOW + 1)
    gateAndLogRoute(
      route({ how: 'model', autoClass: null }),
      { ...base, mark: true, key: 'k' },
      NOW
    )
    expect(row()).toEqual({ how: 'ref', auto: 1, auto_class: 'question' })
  })

  it('a manual mark (the tail of a question) replaces an auto row with auto = 0 and keeps no send first (router v4 T6h)', () => {
    const c = core()
    decided(c, 'question', 30)
    const log = {
      ...router(c),
      logRoute: (entry: Parameters<typeof logRoute>[1]) => logRoute(c, entry)
    }
    const base = { settings: {}, router: log, key: 'k' }
    // A poll that stopped before saving the card left an automatic row.
    gateAndLogRoute(route({ how: 'ref', autoClass: 'question' }), { ...base, mark: true }, NOW)
    const row = () => c.db.prepare("SELECT auto FROM router_log WHERE key = 'k'").get()
    expect(row()).toEqual({ auto: 1 })
    const done = gateAndLogRoute(
      route({ how: 'ref', autoClass: 'question', sendFirst: true }),
      { ...base, mark: true, manual: true },
      NOW + 1
    )
    expect(done).toMatchObject({ auto: false, sendFirst: false, manual: true })
    expect(row()).toEqual({ auto: 0 })
  })

  it('work-crumb comes from our Approve binding only, and a text naming another chat’s task has no class', async () => {
    const chat = (id: string, extra: Partial<HqRouterChat> = {}): HqRouterChat => ({
      sessionId: id,
      title: `Chat ${id}`,
      project: 'acme',
      repoId: 'repo',
      role: 'worker',
      leadId: null,
      taskRef: null,
      lastReport: null,
      waitsOnAuthor: [],
      lastActivityAt: NOW - 1_000,
      ...extra
    })
    const draft = (text: string): HqIntakeDraft => ({
      channel: 'C1',
      ts: '200.000001',
      threadTs: '100.000001',
      author: 'Ann',
      authorSlackId: 'U1',
      venue: 'channel',
      text,
      links: [],
      files: [],
      permalink: null,
      at: NOW
    })
    const deps = (extra: Partial<HqRouterDeps>): HqRouterDeps => ({
      chats: () => [chat('w1'), chat('b', { taskRef: 'DEV-1234' })],
      crumb: () => ({ chat: 'w1', lead: null, chatTitle: 'W1' }),
      boundChat: () => null,
      history: () => [],
      waitsOn: () => new Map(),
      jev: null,
      fallback: async () => ({ ok: false, error: 'off' }),
      now: () => NOW,
      ...extra
    })
    const approved = {
      binding: () => ({ task: 'work-1', chat: 'w1', source: 'approve' as const }),
      workTarget: () => ({ chat: 'w1', lead: null, chatTitle: null })
    }
    expect(await routeHqIntake(draft('done'), deps(approved))).toMatchObject({
      target: 'w1',
      how: 'crumb',
      autoClass: 'work-crumb'
    })
    // A footer's crumb (deps.crumb) is text anyone can paste: no class.
    expect(await routeHqIntake(draft('done'), deps({}))).toMatchObject({
      how: 'crumb',
      autoClass: null
    })
    expect(await routeHqIntake(draft('done, and DEV-1234?'), deps(approved))).toMatchObject({
      target: 'w1',
      autoClass: null
    })
    const asking = deps({
      crumb: () => null,
      waitsOn: () => new Map([['w1', ['Is the export ready?']]])
    })
    expect(await routeHqIntake(draft('yes'), asking)).toMatchObject({
      how: 'question',
      autoClass: 'question'
    })
    expect(await routeHqIntake(draft('yes, see DEV-1234'), asking)).toMatchObject({
      how: 'question',
      autoClass: null
    })
  })
})

describe('router v4 T6: the anchor as proof', () => {
  const dm = { ok: true as const, target: 'chat-1', anchor: { via: 'dm' as const } }
  it('proves its chat in a DM and in a thread, not by our last message in a group DM', () => {
    expect(anchorProofTarget(dm, 'dm')).toBe('chat-1')
    expect(anchorProofTarget({ ...dm, anchor: { via: 'thread' } }, 'group')).toBe('chat-1')
    expect(anchorProofTarget(dm, 'group')).toBeNull()
    expect(anchorProofTarget({ ok: false }, 'dm')).toBeNull()
  })
})
