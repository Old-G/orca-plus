// Custom build (hq-router T7): Slack reads that stop short, against the real store and the real reader — an old
// 👾 a later read reaches is never taken for a new one, on a decided card or on a delivered answer.
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import type { HqRouterModeSettings } from '../../shared/hq-router-mode'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake
} from '../../shared/hq-slack-intake'
import type { HqIntakeTaken } from '../../shared/hq-router-send-first'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type * as SlackRequestModule from '../slack/slack-request'
import { SlackApiError } from '../slack/slack-request'
import { createSlackIntakeApi } from '../slack/slack-reader-api'
import { setSlackVoiceBook } from '../slack/slack-voice-book'
import { hqPassableWaitings, type HqHeldAnswersSource } from './hq-held-answers'
import { hqMarkSightings, type HqAnswerMarkState } from './hq-intake-answers'
import { hqDecidedMarks } from './hq-intake-decided'
import { reopenHqIntakes } from './hq-intake-reopen'
import { passHqMarkedAnswer } from './hq-router-answer-by-hand'
import { bindHqRouterMode } from './hq-router-mode'
import { hqIntakeOwnerHandled, pollHqSlackIntake } from './hq-slack-intake'
import { passHqWaitingReply, type HqWaitingReplyPassDeps } from './hq-waiting-reply-pass'

const { slack } = vi.hoisted(() => ({ slack: vi.fn() }))
vi.mock('../slack/slack-request', async (importOriginal) => ({
  ...(await importOriginal<typeof SlackRequestModule>()),
  slackRequest: slack
}))

const SAID = 1_792_184_000_000
const FRESH = '1792184000.000000'
const OLD = ['1792183000.000000', '1792182000.000000', '1792181000.000000']
const keyOf = (ts: string) => hqIntakeKey({ channel: 'DANN001', ts })

type Read = 'short' | 'capped' | 'complete'

let db: PulseDb
let now: number
let saved: HqRouterModeSettings
let sent: string[]
let runtime: HqHeldAnswersSource & Parameters<typeof reopenHqIntakes>[0]
let sightings: ReturnType<typeof hqMarkSightings>
let answerStates: Map<string, HqAnswerMarkState>
/** Messages under the owner's 👾, as Slack lists them: the first is on page one, the rest further on. */
let marked: string[]
/** The chat that has a message: in the app each ask reads a day of finished turns. */
let inWork: Mock<(draft: { ts: string }) => HqIntakeTaken | null>
/** The one of them that is a voice message, and its words once heard. */
let voice: { ts: string; words?: string } | null

beforeEach(() => {
  now = SAID + 1_000
  let id = 0
  db = new PulseDb(':memory:', { now: () => now, newId: () => `id-${(id += 1)}` })
  saved = { hqRouterMode: 'manual', hqRouterModeAt: 0 }
  sent = []
  marked = [FRESH, ...OLD]
  voice = null
  inWork = vi.fn(() => null)
  setSlackVoiceBook(() => ({
    textOf: () => voice?.words,
    ask: () => (voice?.words ? 'done' : 'soon'),
    late: () => [],
    lateRead: () => undefined,
    run: async () => undefined
  }))
  sightings = hqMarkSightings()
  answerStates = new Map()
  bindHqRouterMode(() => saved)
  runtime = {
    pulseListInbox: (includeDone, options) => db.listInbox({ includeDone, ...options }),
    pulseListWaitings: (filter) => db.listWaitings(filter),
    pulseReopenInboxCard: (card, change) => db.reopenInboxCard(card, change)
  }
})
afterEach(() => {
  bindHqRouterMode(null)
  setSlackVoiceBook(null)
  slack.mockReset()
})

const openKeys = () => db.listInbox({ kind: HQ_INTAKE_KIND }).map((item) => item.dedupeKey)

function decidedCard(ts: string): void {
  db.addInboxItem({
    ...hqIntakeBellItem({
      channel: 'DANN001',
      ts,
      threadTs: null,
      author: 'Ann',
      authorSlackId: 'UANN',
      venue: 'dm',
      text: 'Can you check the label?',
      links: [],
      files: [],
      permalink: null,
      at: Number(ts) * 1000,
      repoId: null,
      project: null,
      summary: '',
      byHand: true
    }),
    kind: HQ_INTAKE_KIND
  })
  const card = db.listInbox({ kind: HQ_INTAKE_KIND }).find((item) => item.dedupeKey === keyOf(ts))
  db.markInboxDone(card!.id, 'skipped')
}

const passDeps = (): HqWaitingReplyPassDeps => ({
  listOpen: () => hqPassableWaitings(runtime),
  deliver: async (waiting, _prompt, valid) => {
    if (!valid()) {
      return null
    }
    sent.push(waiting.agentSessionId ?? '')
    return true
  },
  markDelivered: (id, ts, skipped) => void db.markWaitingReplyDelivered(id, ts, skipped)
})

async function deliveredAnswer(ts: string): Promise<void> {
  const { id } = db.addWaiting({
    direction: 'on-them',
    title: `Phone hours on ${ts}?`,
    source: 'slack',
    sourceRef: `slack:DANN001:${Number(ts) - 60}.000100`,
    agentSessionId: 'chat-1'
  })
  db.recordWaitingReply(id, { text: 'Sun–Thu', author: 'Ann', ts })
  expect(await passHqWaitingReply(passDeps(), id, ts)).toMatchObject({ ok: true })
}

function slackLists(read: Read): void {
  const items = marked.map((ts) => ({
    type: 'message',
    channel: 'DANN001',
    message: {
      ts,
      user: 'UANN',
      text: ts === voice?.ts ? '' : 'Can you check the label?',
      ...(ts === voice?.ts ? { files: [{ id: 'F1', subtype: 'slack_audio' }] } : {}),
      reactions: [{ name: 'space_invader', users: ['UOWNER'] }]
    }
  }))
  let page = 0
  slack.mockImplementation(async (_token: string, method: string) => {
    if (method !== 'reactions.list') {
      return { ok: true }
    }
    page += 1
    if (page === 1) {
      const more = read === 'complete' ? '' : 'next'
      return {
        items: read === 'complete' ? items : items.slice(0, 1),
        response_metadata: { next_cursor: more }
      }
    }
    if (read === 'short') {
      throw new SlackApiError('invalid_cursor')
    }
    // Why: an owner with years of reactions — Slack still has more after the last page read.
    return { items: page === 2 ? items.slice(1) : [], response_metadata: { next_cursor: 'next' } }
  })
}

/** One half-minute pass; a card it raises by itself goes to its chat in Auto. */
async function poll(read: Read): Promise<void> {
  now += 30_000
  slackLists(read)
  const rows = () => db.listInbox({ includeDone: true, kind: HQ_INTAKE_KIND })
  const waitings = db.listWaitings({}).filter((waiting) => waiting.replyTs)
  await pollHqSlackIntake({
    read: (run) => run(createSlackIntakeApi('xoxp-test', 'UOWNER', async () => 'Ann')),
    skipMentions: () => true,
    raised: () => new Map(rows().map((row) => [row.dedupeKey ?? '', row.refId])),
    handled: () => hqIntakeOwnerHandled(rows()),
    open: () =>
      new Map(rows().flatMap((r) => (r.doneAt === null ? [[r.dedupeKey!, r.refId]] : []))),
    decided: () => hqDecidedMarks(rows(), (channel, ts) => db.router.aiMarkTimes(channel, ts)),
    markSeen: (draft) => db.router.markSeen(hqIntakeKey(draft), now, 'intake', draft.threadTs),
    guess: async () => ({ repoId: null, project: null, summary: '' }),
    sync: (kind, items) => void db.syncInboxKind(kind, items),
    sightings,
    answers: () =>
      waitings.map((waiting) => ({
        channel: 'DANN001',
        authorSlackId: null,
        at: Number(waiting.replyTs) * 1000,
        ts: waiting.replyTs,
        waitingId: waiting.id
      })),
    passAnswer: (id, ts, place) =>
      passHqMarkedAnswer(
        passDeps(),
        db.listWaitings({}).find((waiting) => waiting.id === id) ?? null,
        id,
        ts,
        place?.markedAfter ?? null
      ),
    answerMarks: {
      of: (key) => answerStates.get(key) ?? null,
      mark: (key, state) => void (answerStates.has(key) || answerStates.set(key, state)),
      correct: (key) => void answerStates.set(key, 'routed'),
      started: () => true,
      start: () => undefined
    },
    inWork,
    reopen: (marks) => reopenHqIntakes(runtime, 0, marks),
    now: () => now
  })
}

it.each(['capped', 'complete'] as const)(
  'a short read then a full one reopens no decided card (%s)',
  async (full) => {
    marked = []
    await poll('capped')
    marked = [FRESH, ...OLD]
    OLD.forEach(decidedCard)
    for (const read of ['short', 'short', 'short', full, full] as const) {
      await poll(read)
      expect(openKeys()).toEqual([keyOf(FRESH)])
    }
  }
)

it.each(['auto', 'manual'] as const)(
  'a short read then a full one passes no delivered answer again (%s)',
  async (mode) => {
    saved = { hqRouterMode: 'auto', hqRouterModeAt: 0 }
    for (const ts of OLD) {
      await deliveredAnswer(ts)
    }
    expect(sent).toHaveLength(3)
    saved = { hqRouterMode: mode, hqRouterModeAt: now }
    for (const read of ['short', 'short', 'capped', 'complete'] as const) {
      await poll(read)
      // A second card of a delivered answer is how it goes to a chat again: Auto sends it, Manual offers it.
      expect(openKeys()).toEqual([keyOf(FRESH)])
    }
    expect(sent).toHaveLength(3)
  }
)

it('a restart with a short first read reopens no decided card', async () => {
  OLD.slice(0, 2).forEach(decidedCard)
  await deliveredAnswer(OLD[2])
  await poll('complete')
  sightings = hqMarkSightings()
  // The restarted run has no record of this 👾, as after an answer passed by its card's button.
  answerStates.clear()
  for (const read of ['short', 'complete', 'short', 'capped'] as const) {
    await poll(read)
    expect(openKeys()).toEqual([keyOf(FRESH)])
  }
  expect(sent).toEqual(['chat-1'])
})

it('a live mark after a short read still brings its card back', async () => {
  const [pushed, listed, answer] = OLD
  marked = [FRESH]
  decidedCard(pushed)
  decidedCard(listed)
  await deliveredAnswer(answer)
  await poll('complete')
  await poll('short')
  // Slack's push names the time of one 👾; the other two came while the socket was down.
  sightings.pushed(keyOf(pushed), now + 1_000)
  marked = [pushed, listed, answer, FRESH]
  await poll('short')
  expect(openKeys()).toContain(keyOf(pushed))
  await poll('capped')
  expect(openKeys().toSorted()).toEqual([FRESH, ...OLD].map(keyOf).toSorted())
  expect(sent).toEqual(['chat-1'])
})

it('a voice message waiting for its words neither hides a live mark nor becomes one', async () => {
  const [live, spoken] = OLD
  voice = { ts: spoken }
  marked = [FRESH, spoken]
  decidedCard(live)
  decidedCard(spoken)
  await poll('complete')
  marked = [live, FRESH, spoken]
  await poll('complete')
  voice = { ts: spoken, words: 'Can you check the label?' }
  await poll('complete')
  expect(openKeys().toSorted()).toEqual([FRESH, live].map(keyOf).toSorted())
})

it('a router pass with many decided cards does not hold the main process', async () => {
  const many = Array.from({ length: 60 }, (_, i) => `${1792180000 + i}.000000`)
  marked = [FRESH, ...many]
  many.forEach(decidedCard)
  // Slack's push told when each 👾 was put, all before their cards were closed.
  many.forEach((ts) => sightings.pushed(keyOf(ts), now - 1))
  const reads = vi.spyOn(runtime, 'pulseListInbox')
  await poll('complete')
  expect(openKeys()).toEqual([keyOf(FRESH)])
  expect(reads).toHaveBeenCalledTimes(1)
  // FRESH is a new card, so its chat is asked for; no decided card's is.
  expect(inWork.mock.calls.map(([draft]) => draft.ts)).toEqual([FRESH])

  const taken = { chat: 'chat-1', title: 'Labels', at: now, report: null }
  inWork.mockReset().mockReturnValue(taken)
  sightings.pushed(keyOf(many[7]), now + 1_000)
  await poll('complete')
  expect(inWork.mock.calls.map(([draft]) => draft.ts)).toEqual([many[7]])
  const back = db.listInbox({ kind: HQ_INTAKE_KIND }).find((i) => i.dedupeKey === keyOf(many[7]))
  expect(readHqIntake(back?.refId ?? null)?.taken).toEqual(taken)
})

const WEEK = 7 * 24 * 60 * 60_000
const HEAD = '1792183900.000000'
const TAIL = '1792183960.000000'

/** A card holding two marked messages, closed by the owner while both were days old. */
async function decidedBurst(action = 'skipped'): Promise<void> {
  marked = [HEAD, TAIL]
  await poll('complete')
  const rows = db.listInbox({ kind: HQ_INTAKE_KIND })
  const head = rows.find((row) => row.dedupeKey === keyOf(HEAD))!
  const card = readHqIntake(head.refId)!
  db.setInboxCard(head.id, {
    title: head.title,
    body: head.body,
    refId: JSON.stringify({ ...card, more: [TAIL], lastAt: Number(TAIL) * 1000 })
  })
  rows.filter((row) => row !== head).forEach((row) => db.markInboxDone(row.id, 'gone'))
  await poll('complete')
  expect(openKeys()).toEqual([keyOf(HEAD)])
  db.markInboxDone(head.id, action)
}
const atWeekEdge = () => void (now = Number(HEAD) * 1000 + WEEK + 5_000)

it('the second message of a decided burst raises no card at the week edge', async () => {
  await decidedBurst()
  atWeekEdge()
  sightings = hqMarkSightings()
  for (const read of ['complete', 'complete'] as const) {
    await poll(read)
    expect(openKeys()).toEqual([])
  }
})

it('a live mark on a decided burst still brings a card', async () => {
  await decidedBurst()
  sightings.pushed(keyOf(TAIL), now + 1_000)
  await poll('complete')
  expect(openKeys()).toEqual([keyOf(TAIL)])
  // The card stays while it waits, a restart included, and its own closing is a decision too.
  sightings = hqMarkSightings()
  await poll('complete')
  expect(openKeys()).toEqual([keyOf(TAIL)])
  db.markInboxDone(db.listInbox({ kind: HQ_INTAKE_KIND })[0].id, 'skipped')
  await poll('complete')
  atWeekEdge()
  await poll('complete')
  expect(openKeys()).toEqual([])
})

it('a burst the bell closed by itself decides nothing', async () => {
  await decidedBurst('gone')
  await poll('complete')
  expect(openKeys()).not.toEqual([])
})

it('a finished message raises no card for its old mark, and does for the first one after', async () => {
  const [before, after] = OLD
  const mark = (ts: string) => db.router.markSeen(keyOf(ts), now, 'intake', null)
  mark(before)
  for (const ts of [before, after]) {
    db.router.aiTaken({ channel: 'DANN001', ts, chat: 'chat-1', via: 'answer', at: now })
    db.router.aiFinished({ channel: 'DANN001', ts, chat: 'chat-1', at: now + 1_000 })
  }
  marked = [before, after]
  await poll('complete')
  expect(openKeys()).toEqual([keyOf(after)])
})
