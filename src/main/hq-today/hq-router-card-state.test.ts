import { describe, expect, it } from 'vitest'
import { readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import {
  HQ_ROUTER_IDLE_GRACE_MS,
  hqRouterSentState,
  hqRouterSettleDone,
  hqRouterTakenBy,
  hqRouterTakenCard
} from './hq-router-card-state'
import { hqRouterLogKey } from './hq-intake-close-route'
import { hqRouterMessageRef } from '../../shared/hq-router-send-first'
import type { HqRouterFinishedTurn, HqRouterSend } from './hq-router-send-first'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const T0 = Date.UTC(2026, 11, 3, 9, 42, 45)
const MIN = 60_000

const draft = (over: Partial<HqIntakeDraft> = {}): HqIntakeDraft => ({
  channel: 'D0ANN',
  ts: '1796290676.952099',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U0ANN',
  venue: 'dm',
  text: 'Merged the branch into main',
  links: [],
  files: [],
  permalink: 'https://acme.slack.com/archives/D0ANN/p1796290676952099',
  at: T0 - 30_000,
  ...over
})

const sentCard = (over: Partial<HqIntake> = {}): HqIntake => ({
  ...draft(),
  repoId: null,
  project: 'acme-odoo',
  summary: 'Merged the branch',
  route: {
    target: 'chat-bob',
    targetTitle: 'acme-odoo/fix',
    repoId: null,
    project: 'acme-odoo',
    level: 'worker',
    how: 'crumb',
    why: 'Breadcrumb',
    auto: false,
    sendFirst: true,
    alternatives: [],
    confidence: null,
    model: null
  },
  sent: { chat: 'chat-bob', title: 'acme-odoo/fix', at: T0 },
  ...over
})

const turn = (at: number, text: string, chat = 'chat-bob'): HqRouterFinishedTurn => ({
  chat,
  at,
  text
})

const KEY = hqRouterLogKey(sentCard())
const onlyThis = (): string => KEY
const opts = { lastSendTo: onlyThis, busy: false, now: T0 + 10 * MIN }

describe('hqRouterSentState (A5)', () => {
  const sent = sentCard().sent!

  it('is working until the chat finishes a turn after the send', () => {
    expect(hqRouterSentState(sent, KEY, [turn(T0 - MIN, 'older work')], opts)).toEqual({
      state: 'working'
    })
  })

  it('is done with the report line when the chat finished without «не моё»', () => {
    const state = hqRouterSentState(
      sent,
      KEY,
      [turn(T0 + 55_000, '\nAnn merged DEV-1 into main; prod matches the branch.\nmore')],
      opts
    )
    expect(state).toEqual({
      state: 'done',
      at: T0 + 55_000,
      report: 'Ann merged DEV-1 into main; prod matches the branch.'
    })
  })

  it('is refused when the chat answered «не моё»', () => {
    expect(hqRouterSentState(sent, KEY, [turn(T0 + MIN, 'не моё: other work')], opts)).toEqual({
      state: 'refused'
    })
  })

  it('does not take a «не моё» to a newer message sent to the same chat as its own', () => {
    const newer = (): string => 'slack:D0BOB:1.0'
    expect(
      hqRouterSentState(sent, KEY, [turn(T0 + MIN, 'не моё: the other one')], {
        ...opts,
        lastSendTo: newer
      })
    ).toMatchObject({ state: 'done' })
  })

  it('stays working while the chat is busy — a queue ahead of it is still running', () => {
    const turns = [turn(T0 + 20_000, 'finished the earlier task')]
    expect(hqRouterSentState(sent, KEY, turns, { ...opts, busy: true })).toEqual({
      state: 'working'
    })
    expect(
      hqRouterSentState(sent, KEY, [...turns, turn(T0 + 3 * MIN, 'took it: done')], opts)
    ).toMatchObject({ state: 'done', at: T0 + 3 * MIN })
  })

  it('waits the idle grace after the last turn, so a queued turn can start', () => {
    const turns = [turn(T0 + 20_000, 'did it')]
    const at = T0 + 20_000 + HQ_ROUTER_IDLE_GRACE_MS
    expect(hqRouterSentState(sent, KEY, turns, { ...opts, now: at - 1 })).toEqual({
      state: 'working'
    })
    expect(hqRouterSentState(sent, KEY, turns, { ...opts, now: at })).toMatchObject({
      state: 'done',
      report: 'did it'
    })
  })

  it('takes a late «не моё» that names this message as a refusal', () => {
    const late = T0 + 7 * 60 * MIN
    const text = `не моё #${hqRouterMessageRef(KEY)}: other work`
    expect(
      hqRouterSentState(sent, KEY, [turn(late, text)], { ...opts, now: late + 5 * MIN })
    ).toEqual({ state: 'refused' })
  })

  it('closes a message whose turn came after the not-mine window (a long queue)', () => {
    const late = T0 + 7 * 60 * MIN
    expect(
      hqRouterSentState(sent, KEY, [turn(late, 'done late')], { ...opts, now: late + 5 * MIN })
    ).toMatchObject({ state: 'done' })
  })
})

describe('hqRouterSettleDone (A5: 03.12 12:42 → 12:45)', () => {
  it('closes the sent card once its chat is done — no «OK», nothing sent again', () => {
    const cards = new Map([['k1', sentCard()]])
    let asked = 0
    const done = hqRouterSettleDone(cards, new Set(), {
      finishedTurns: (since) => {
        asked += 1
        expect(since).toBe(T0)
        return [turn(T0 + 55_000, 'Ann merged our branch into main; prod matches it.')]
      },
      lastSendTo: onlyThis,
      now: () => T0 + 3 * MIN
    })
    expect(asked).toBe(1)
    expect(done).toHaveLength(1)
    const [key, card] = done[0]
    expect(key).toBe('k1')
    expect(card.sent?.done).toEqual({
      at: T0 + 55_000,
      report: 'Ann merged our branch into main; prod matches it.'
    })
    expect(card.sent?.chat).toBe('chat-bob')
  })

  it('leaves a card the owner handled, one still working, and one already done', () => {
    const cards = new Map([
      ['handled', sentCard()],
      ['working', sentCard({ sent: { chat: 'chat-carl', title: null, at: T0 } })],
      [
        'closed',
        sentCard({ sent: { chat: 'chat-bob', title: null, at: T0, done: { at: T0, report: '' } } })
      ],
      ['unsent', sentCard({ sent: undefined })]
    ])
    const done = hqRouterSettleDone(cards, new Set(['handled']), {
      finishedTurns: () => [turn(T0 + MIN, 'done')],
      lastSendTo: onlyThis,
      now: () => T0 + 3 * MIN
    })
    expect(done).toEqual([])
  })

  it('round-trips the saved card: done survives the bell payload', () => {
    const card = sentCard({
      sent: {
        chat: 'chat-bob',
        title: 'x',
        at: T0,
        done: { at: T0 + 1, report: 'r' }
      }
    })
    expect(readHqIntake(JSON.stringify(card))?.sent).toEqual(card.sent)
  })
})

describe('hqRouterTakenBy (A2: 03.12 11:48)', () => {
  const send = (over: Partial<HqRouterSend> = {}): HqRouterSend => ({
    chat: 'chat-bob',
    at: T0 - 5 * MIN,
    refusedAt: null,
    reason: null,
    ...over
  })
  const base = {
    sends: (): readonly HqRouterSend[] => [],
    answers: [],
    passedTo: () => null,
    chatInfo: (chat: string) => ({ title: `title of ${chat}`, report: 'Working on the refund' })
  }

  it('names the chat the router already sent this very message to', () => {
    const taken = hqRouterTakenBy(draft(), { ...base, sends: () => [send()] })
    expect(taken).toEqual({
      chat: 'chat-bob',
      title: 'title of chat-bob',
      at: T0 - 5 * MIN,
      report: 'Working on the refund'
    })
  })

  it('does not count a send the chat refused', () => {
    expect(
      hqRouterTakenBy(draft(), { ...base, sends: () => [send({ refusedAt: T0, reason: 'no' })] })
    ).toBeNull()
  })

  it('takes a DM message of the same series as an answer already passed to its chat', () => {
    const answer = {
      channel: 'D0ANN',
      authorSlackId: 'U0ANN',
      at: T0 - 2 * MIN,
      ts: '1796290500.000100',
      waitingId: 'w1'
    }
    const passedTo = (id: string) => (id === 'w1' ? { chat: 'chat-lead-2', at: T0 - MIN } : null)
    const taken = hqRouterTakenBy(draft(), { ...base, answers: [answer], passedTo })
    expect(taken).toMatchObject({ chat: 'chat-lead-2', at: T0 - MIN })
    const card = hqRouterTakenCard(draft(), { repoId: null, project: null, summary: 's' }, taken!)
    expect(card.route).toBeUndefined()
    expect(readHqIntake(JSON.stringify(card))?.taken).toEqual(taken)
  })

  it('leaves a message outside the series, of another person, in a channel, or not passed yet', () => {
    const answer = {
      channel: 'D0ANN',
      authorSlackId: 'U0ANN',
      at: T0 - 2 * MIN,
      ts: '1796290500.000100',
      waitingId: 'w1'
    }
    const passedTo = (): { chat: string; at: number } | null => ({
      chat: 'chat-lead-2',
      at: T0 - MIN
    })
    const run = (d: HqIntakeDraft, over: Partial<typeof answer> = {}, passed = passedTo) =>
      hqRouterTakenBy(d, { ...base, answers: [{ ...answer, ...over }], passedTo: passed })
    expect(run(draft({ at: T0 + 20 * MIN }))).toBeNull()
    expect(run(draft(), { authorSlackId: 'U0BOB' })).toBeNull()
    expect(run(draft({ venue: 'channel', channel: 'C0ACME' }), { channel: 'C0ACME' })).toBeNull()
    expect(run(draft(), {}, () => null)).toBeNull()
    // A waiting with no place ties a 1:1 DM, never a group DM.
    expect(run(draft(), { channel: null as unknown as string })).not.toBeNull()
    expect(run(draft({ venue: 'group' }), { channel: null as unknown as string })).toBeNull()
  })

  it('does not copy a mention card\'s `via` into the «Already in work» card', () => {
    const mention = { ...sentCard({ sent: undefined }), via: 'mention' as const }
    const card = hqRouterTakenCard(draft(), mention, {
      chat: 'chat-bob',
      title: null,
      at: T0,
      report: null
    })
    expect(card.via).toBeUndefined()
  })
})
