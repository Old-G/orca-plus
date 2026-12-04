// Router not-mine loop (owner 02.12): on 01.12 one Slack message (a 👾 the owner had already cancelled) went
// to the same chat every half minute, 34 times, though the chat answered «не моё» each time.
import { afterEach, describe, expect, it } from 'vitest'
import type { HqRoute } from '../../shared/hq-router'
import {
  hqRouterMessageRef,
  hqRouterNotMine,
  hqRouterNotMineRef,
  hqRouterSendFirstPrompt
} from '../../shared/hq-router-send-first'
import { hqIntakeBellItem, type HqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { hqPlanLeadPassedOn, hqPlanLeadRefs } from '../hq-journal/hq-lead-plan-line'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { logRoute } from '../orca-plus/pulse/pulse-router-graph'
import {
  autoSentTo,
  cancelAutoOutcome,
  ownerClosedAuto,
  reopenAutoOutcome,
  rewriteAutoOutcome,
  routerAutoRecords,
  unmarkAutoRoute
} from '../orca-plus/pulse/pulse-router-outcomes'
import {
  recordRouterRefusal,
  recordRouterSend,
  routerLastSendTo,
  routerSendsOf
} from '../orca-plus/pulse/pulse-router-sends'
import { hqRouterLogKey } from './hq-intake-close-route'
import { gateAndLogRoute } from './hq-router-auto-gate'
import {
  followNotMine,
  sendFirstCard,
  type HqRouterFinishedTurn,
  type HqRouterSendFirstDeps
} from './hq-router-send-first'
import { pollHqSlackIntake, type HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const NOW = Date.UTC(2026, 11, 1, 18)
const MIN = 60_000
const open: PulseCore[] = []
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})
let ids = 0
function core(): PulseCore {
  const c = new PulseCore(':memory:', { now: () => NOW, newId: () => `id-${(ids += 1)}` })
  open.push(c)
  return c
}

const route = (extra: Partial<HqRoute> = {}): HqRoute => ({
  target: 'a',
  targetTitle: 'A',
  repoId: null,
  project: null,
  level: 'lead',
  how: 'ref', // T11: only a strong signal sends first
  why: 'Breadcrumb',
  auto: false,
  alternatives: [
    { sessionId: 'b', title: 'B', repoId: null },
    { sessionId: 'c', title: 'C', repoId: null }
  ],
  confidence: null,
  model: null,
  ...extra
})

function draft(ts: string): HqIntakeDraft {
  return {
    channel: 'D0AAAAAAAAA',
    ts,
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'U1',
    venue: 'dm',
    text: 'Sales and revenue — what exactly?',
    links: [],
    files: [],
    permalink: null,
    at: NOW - MIN
  }
}

const card = (ts = '1795000000.000100', extra: Partial<HqIntake> = {}): HqIntake => ({
  ...draft(ts),
  repoId: null,
  project: null,
  summary: 'Sales and revenue',
  route: route({ sendFirst: true }),
  ...extra
})

/** The middle zone on a real router log; `turns` are the chats' finished turns. */
function wired(c: PulseCore, turns: HqRouterFinishedTurn[], closed = new Set<string>()) {
  const sent: { chat: string; ts: string }[] = []
  let now = NOW
  const deps: HqRouterSendFirstDeps = {
    deliver: async (chat, intake) => (sent.push({ chat, ts: intake.ts }), true),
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
    candidate: (chat) => !closed.has(chat),
    now: () => now
  }
  return { deps, sent, tick: (ms: number) => (now += ms), at: () => now }
}

function logged(c: PulseCore, intake: HqIntake): void {
  gateAndLogRoute(
    route(),
    {
      mark: true,
      settings: {},
      router: {
        autoRecords: (since) => routerAutoRecords(c, since),
        logRoute: (entry) => logRoute(c, entry)
      },
      key: hqRouterLogKey(intake)
    },
    NOW
  )
}

describe('router not-mine loop (01.12)', () => {
  it('a card the owner already handled is never sent again, though its 👾 stays and its chat says «не моё»', async () => {
    const c = core()
    const first = card()
    logged(c, first)
    const turns: HqRouterFinishedTurn[] = []
    const { deps: sendFirst, sent, tick } = wired(c, turns)
    const synced: PulseBellInput[][] = []
    let raised = new Map<string, string | null>()
    let handled = new Set<string>()
    const poll = (): HqSlackIntakeDeps => ({
      read: async (run) =>
        run({
          marked: async () => ({ drafts: [draft(first.ts)], complete: true }),
          mentioned: async () => []
        }),
      raised: () => raised,
      handled: () => handled,
      guess: async () => ({ repoId: null, project: null, summary: 'Sales and revenue' }),
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW,
      routerPreTrial: () => new Set(),
      route: async () => route({ sendFirst: true }),
      sendFirst
    })
    await pollHqSlackIntake(poll())
    expect(sent.map((s) => s.chat)).toEqual(['a'])
    // The owner cancels the card: the bell keeps it as it was (sent to A), done; the 👾 stays on the message.
    const [item] = synced[0]
    raised = new Map([[item.dedupeKey ?? '', item.refId ?? null]])
    handled = new Set([item.dedupeKey ?? ''])
    // Hours later chat A answers «не моё» to another message; every poll still finds the frozen card.
    tick(170 * MIN)
    turns.push({ chat: 'a', at: NOW + 170 * MIN, text: 'не моё: про другое' })
    for (let i = 0; i < 20; i++) {
      tick(MIN / 2)
      await pollHqSlackIntake(poll())
    }
    expect(sent.map((s) => s.chat)).toEqual(['a'])
  })

  it('a «не моё» answers the message the chat got last, not an older one the router sent it', async () => {
    const c = core()
    const older = card('1795000000.000100')
    const newer = card('1795010000.000200')
    logged(c, older)
    logged(c, newer)
    const turns: HqRouterFinishedTurn[] = []
    const { deps, sent, tick } = wired(c, turns)
    const olderSent = await sendFirstCard(older, deps)
    tick(170 * MIN)
    const newerSent = await sendFirstCard(newer, deps)
    turns.push({ chat: 'a', at: NOW + 170 * MIN + 20_000, text: 'не моё: не мой проект' })
    tick(MIN)
    const changed = await followNotMine(
      new Map([
        ['older', olderSent],
        ['newer', newerSent]
      ]),
      deps
    )
    expect([...changed.keys()]).toEqual(['newer'])
    expect(sent).toEqual([
      { chat: 'a', ts: older.ts },
      { chat: 'a', ts: newer.ts },
      { chat: 'b', ts: newer.ts }
    ])
  })

  it('a card whose new state is never saved: each chat gets the message once, then it goes back to the owner', async () => {
    const c = core()
    const first = card()
    logged(c, first)
    const turns: HqRouterFinishedTurn[] = []
    const { deps, sent, tick, at } = wired(c, turns)
    const frozen = await sendFirstCard(first, deps)
    tick(MIN)
    turns.push({ chat: 'a', at: at(), text: 'не моё' })
    // The same stale card (sent to A) every poll, and B answers «не моё» to everything too.
    let last: HqIntake | undefined
    for (let i = 0; i < 20; i++) {
      tick(MIN / 2)
      turns.push({ chat: 'b', at: at(), text: 'не моё: этот чат уже передал лида' })
      last = (await followNotMine(new Map([['k', frozen]]), deps)).get('k') ?? last
    }
    expect(sent.map((s) => s.chat)).toEqual(['a', 'b'])
    expect(last?.sent).toBeUndefined()
    expect(last?.notMine?.map((no) => no.chat)).toEqual(['a', 'b'])
    const back = hqIntakeBellItem(last as HqIntake)
    expect(back.title).toContain('nobody took it')
    expect(back.body).toContain('Nobody took it: «A», «B» said it is not theirs')
  })

  it('a closed chat or a Lead that passed its plan on is not a runner-up; with none left the card comes back', async () => {
    const c = core()
    const first = card()
    logged(c, first)
    const turns: HqRouterFinishedTurn[] = []
    const { deps, sent, tick, at } = wired(c, turns, new Set(['b', 'c']))
    const sentCard = await sendFirstCard(first, deps)
    tick(MIN)
    turns.push({ chat: 'a', at: at(), text: 'не моё' })
    const back = (await followNotMine(new Map([['k', sentCard]]), deps)).get('k')
    expect(sent.map((s) => s.chat)).toEqual(['a'])
    expect(back?.sent).toBeUndefined()
    expect(hqIntakeBellItem(back as HqIntake).body).toContain('Nobody took it: «A»')
  })

  it('two messages queued in one chat: each «не моё» answers the message its #ref names', async () => {
    const c = core()
    const older = card('1795000000.000100')
    const newer = card('1795010000.000200')
    logged(c, older)
    logged(c, newer)
    const turns: HqRouterFinishedTurn[] = []
    const { deps, sent, tick, at } = wired(c, turns)
    const olderSent = await sendFirstCard(older, deps)
    tick(MIN)
    const newerSent = await sendFirstCard(newer, deps)
    // A was still on the older message when the newer one came; its refusal names the older one.
    tick(4 * MIN)
    turns.push({
      chat: 'a',
      at: at(),
      text: `не моё #${hqRouterMessageRef(hqRouterLogKey(older))}: другой проект`
    })
    const first = await followNotMine(
      new Map([
        ['older', olderSent],
        ['newer', newerSent]
      ]),
      deps
    )
    expect([...first.keys()]).toEqual(['older'])
    expect(first.get('older')?.sent?.chat).toBe('b')
    tick(4 * MIN)
    turns.push({
      chat: 'a',
      at: at(),
      text: `не моё: #${hqRouterMessageRef(hqRouterLogKey(newer))} и это не моё`
    })
    const second = await followNotMine(
      new Map([
        ['older', first.get('older') as HqIntake],
        ['newer', newerSent]
      ]),
      deps
    )
    expect([...second.keys()]).toEqual(['newer'])
    expect(second.get('newer')?.notMine).toEqual([
      { chat: 'a', title: 'A', reason: 'и это не моё' }
    ])
    expect(sent).toEqual([
      { chat: 'a', ts: older.ts },
      { chat: 'a', ts: newer.ts },
      { chat: 'b', ts: older.ts },
      { chat: 'b', ts: newer.ts }
    ])
  })

  it('a send from before router_sends (in router_log only) is not sent again after the upgrade', async () => {
    const c = core()
    const first = card()
    logged(c, first)
    rewriteAutoOutcome(c, hqRouterLogKey(first), {
      chosen: 'b',
      at: NOW - MIN,
      reason: 'not-mine',
      by: 'router'
    })
    const { deps, sent } = wired(c, [])
    const again = await sendFirstCard(first, deps)
    expect(sent).toEqual([])
    expect(again.sent).toEqual({ chat: 'b', title: 'B', at: NOW - MIN })
    expect(routerSendsOf(c, hqRouterLogKey(first)).map((send) => send.chat)).toEqual(['b'])
  })

  it('a refusal recorded by a poll that stopped before passing it on: the next poll passes it on', async () => {
    const c = core()
    const first = card()
    logged(c, first)
    const { deps, sent, tick, at } = wired(c, [])
    const sentCard = await sendFirstCard(first, deps)
    tick(MIN)
    recordRouterRefusal(c, hqRouterLogKey(first), 'a', at(), 'не мой проект')
    const next = (await followNotMine(new Map([['k', sentCard]]), deps)).get('k')
    expect(sent.map((s) => s.chat)).toEqual(['a', 'b'])
    expect(next?.sent?.chat).toBe('b')
    expect(next?.notMine?.map((no) => no.chat)).toEqual(['a'])
  })

  it('a card the owner cancelled goes nowhere else, and his outcome stays', async () => {
    const c = core()
    const first = card()
    logged(c, first)
    const turns: HqRouterFinishedTurn[] = []
    const { deps, sent, tick, at } = wired(c, turns)
    const sentCard = await sendFirstCard(first, deps)
    cancelAutoOutcome(c, hqRouterLogKey(first), NOW + MIN)
    tick(2 * MIN)
    turns.push({ chat: 'a', at: at(), text: 'не моё' })
    const changed = await followNotMine(new Map([['k', sentCard]]), deps)
    expect(changed.size).toBe(0)
    expect(sent.map((s) => s.chat)).toEqual(['a'])
    expect(ownerClosedAuto(c, hqRouterLogKey(first))).toBe(true)
  })

  it('the #ref: the prompt asks for it, a refusal may carry it before or after the colon', () => {
    const ref = hqRouterMessageRef('slack:D0AAAAAAAAA:1795000000.000100')
    expect(ref).toMatch(/^[0-9a-z]{6}$/)
    expect(hqRouterMessageRef('slack:D0AAAAAAAAA:1795000000.000101')).not.toBe(ref)
    expect(hqRouterSendFirstPrompt('body', ref)).toContain(`«не моё #${ref}: <why`)
    expect(hqRouterNotMine(`не моё #${ref}: другой проект`)).toBe('другой проект')
    expect(hqRouterNotMineRef(`не моё #${ref}: другой проект`)).toBe(ref)
    expect(hqRouterNotMine(`**Не моё** #${ref}`)).toBe('')
    expect(hqRouterNotMine(`не моё: #${ref} — другой проект`)).toBe('другой проект')
    expect(hqRouterNotMineRef(`не моё: #${ref} — другой проект`)).toBe(ref)
    expect(hqRouterNotMineRef('не моё: другой проект')).toBeNull()
    expect(hqRouterNotMineRef(`Беру #${ref}`)).toBeNull()
    expect(hqRouterNotMineRef('не моё: see issue #123456')).toBeNull()
    expect(hqRouterNotMine('не моё: see issue #123456')).toBe('see issue #123456')
  })

  it('after the upgrade: two old cards sent to one chat — a «не моё» without a ref answers the newer, whichever comes first', async () => {
    const c = core()
    const older = card('1795000000.000100')
    const newer = card('1795010000.000200')
    logged(c, older)
    logged(c, newer)
    const turns: HqRouterFinishedTurn[] = [{ chat: 'a', at: NOW + 3 * MIN, text: 'не моё' }]
    const { deps, sent } = wired(c, turns)
    const changed = await followNotMine(
      new Map([
        ['older', { ...older, sent: { chat: 'a', title: 'A', at: NOW } }],
        ['newer', { ...newer, sent: { chat: 'a', title: 'A', at: NOW + MIN } }]
      ]),
      deps
    )
    expect([...changed.keys()]).toEqual(['newer'])
    expect(sent).toEqual([{ chat: 'b', ts: newer.ts }])
  })

  it('after the upgrade: the log names a runner-up newer than the card; when it refuses, the first chat does not get it back', async () => {
    const c = core()
    const first = card()
    logged(c, first)
    rewriteAutoOutcome(c, hqRouterLogKey(first), {
      chosen: 'b',
      at: NOW + MIN,
      reason: 'not-mine',
      by: 'router'
    })
    const turns: HqRouterFinishedTurn[] = [{ chat: 'b', at: NOW + 2 * MIN, text: 'не моё' }]
    const { deps, sent } = wired(c, turns)
    const stale = { ...first, sent: { chat: 'a', title: 'A', at: NOW } }
    const back = (await followNotMine(new Map([['k', stale]]), deps)).get('k')
    expect(sent).toEqual([])
    expect(back?.sent).toBeUndefined()
    expect(back?.notMine?.map((no) => no.chat)).toEqual(['a', 'b'])
  })

  it('a send is timed after the chat check: a «не моё» to the older message meanwhile stays the older one’s', async () => {
    const c = core()
    const older = card('1795000000.000100')
    const newer = card('1795010000.000200')
    logged(c, older)
    logged(c, newer)
    const turns: HqRouterFinishedTurn[] = []
    const { deps, sent, tick, at } = wired(c, turns)
    const olderSent = await sendFirstCard(older, deps)
    tick(MIN)
    const slow: HqRouterSendFirstDeps = {
      ...deps,
      candidate: async () => {
        turns.push({ chat: 'a', at: at(), text: 'не моё' })
        tick(MIN)
        return true
      }
    }
    const newerSent = await sendFirstCard(newer, slow)
    const changed = await followNotMine(
      new Map([
        ['older', olderSent],
        ['newer', newerSent]
      ]),
      deps
    )
    expect([...changed.keys()]).toEqual(['older'])
    expect(sent.map((s) => [s.chat, s.ts])).toEqual([
      ['a', older.ts],
      ['a', newer.ts],
      ['b', older.ts]
    ])
  })

  it('the router never reopens or rewrites a row the owner closed', () => {
    const c = core()
    const first = card()
    logged(c, first)
    const key = hqRouterLogKey(first)
    rewriteAutoOutcome(c, key, { chosen: 'a', at: NOW, reason: 'ok', by: 'owner' })
    reopenAutoOutcome(c, key, 'not-mine-twice')
    rewriteAutoOutcome(c, key, { chosen: 'b', at: NOW + MIN, reason: 'not-mine', by: 'router' })
    expect(autoSentTo(c, key)).toBeNull()
    expect(ownerClosedAuto(c, key)).toBe(true)
    const row = c.db
      .prepare('SELECT outcome, chosen, reason FROM router_log WHERE key = ?')
      .get(key)
    expect(row).toEqual({ outcome: 'sent', chosen: 'a', reason: 'ok' })
  })

  it('the plan line: a chat kept only as «(was: …)» passed the Lead on; the Lead it names now did not', () => {
    const refs = hqPlanLeadRefs(
      'plan.md',
      [
        '# Export fix',
        'Lead chat: `chat/lead-export-fix-3` (cccc3333-0000-4000-8000-000000000003) (was: -2 bbbb2222, aaaa1111, 01.12) · started 01.12'
      ].join('\n')
    )
    const passed = (sessionId: string, address: string | null) =>
      hqPlanLeadPassedOn(refs, { sessionId, address })
    expect(passed('aaaa1111-0000-4000-8000-000000000001', 'chat/lead-export-fix')).toBe(true)
    expect(passed('bbbb2222-0000-4000-8000-000000000002', 'chat/lead-export-fix-2')).toBe(true)
    expect(passed('cccc3333-0000-4000-8000-000000000003', 'chat/lead-export-fix-3')).toBe(false)
    expect(passed('dddd4444-0000-4000-8000-000000000004', 'chat/w-t2')).toBe(false)
  })
})
