// Custom build (hq-router mode): the cards the owner passes himself, from the real store — what keeps one
// open, what closes it, and what brings it back.
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { HqRouterModeSettings } from '../../shared/hq-router-mode'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake
} from '../../shared/hq-slack-intake'
import { HQ_WAITING_REPLY_KIND, readHqWaitingReplyRef } from '../../shared/hq-waiting-reply-bell'
import type { PulseInboxItem } from '../../shared/pulse-types'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqCloseFinishedCards } from './hq-ai-marks-card'
import { hqHeldAnswers, hqPassableWaitings, type HqHeldAnswersSource } from './hq-held-answers'
import { hqMarkSightings, hqPassMarkedAnswers } from './hq-intake-answers'
import { reopenHqIntake } from './hq-intake-reopen'
import { hqAnswerByHand, passHqMarkedAnswer } from './hq-router-answer-by-hand'
import { bindHqRouterMode } from './hq-router-mode'
import { hqIntakeOwnerHandled, pollHqSlackIntake, type HqSlackIntakeDeps } from './hq-slack-intake'
import { syncHqWaitingBells } from './hq-waiting-bells'
import {
  passHqWaitingReply,
  skipHqWaitingReply,
  type HqWaitingReplyPassDeps
} from './hq-waiting-reply-pass'

const TS = '1792184260.000000'
const SAID = 1_792_184_260_000
const WEEK = 7 * 24 * 60 * 60_000

let db: PulseDb
let now: number
let saved: HqRouterModeSettings
let sent: string[]
let runtime: HqHeldAnswersSource & Parameters<typeof reopenHqIntake>[0]

beforeEach(() => {
  now = SAID + 1_000
  let id = 0
  db = new PulseDb(':memory:', { now: () => now, newId: () => `id-${(id += 1)}` })
  saved = { hqRouterMode: 'manual', hqRouterModeAt: SAID - 1 }
  sent = []
  bindHqRouterMode(() => saved)
  runtime = {
    pulseListInbox: (includeDone, options) => db.listInbox({ includeDone, ...options }),
    pulseListWaitings: (filter) => db.listWaitings(filter),
    pulseReopenInboxCard: (card, change) => db.reopenInboxCard(card, change)
  }
})
afterEach(() => bindHqRouterMode(null))

const openCards = (kind: string): PulseInboxItem[] => db.listInbox({ kind })
const stored = (id: string) => db.listWaitings({}).find((waiting) => waiting.id === id)!

function sync(): void {
  syncHqWaitingBells({
    listOpen: () => db.listWaitings({ status: 'open' }),
    listHeld: () => hqHeldAnswers(runtime),
    personName: () => null,
    sync: (kind, items) => void db.syncInboxKind(kind, items),
    onChanged: () => undefined,
    now: () => now,
    replyNote: (waiting) => ({ hold: false, why: null, byHand: hqAnswerByHand(waiting) })
  })
}

function answered(): string {
  const { id } = db.addWaiting({
    direction: 'on-them',
    title: 'Phone hours?',
    source: 'slack',
    sourceRef: 'slack:DANN001:1792184199.000100',
    agentSessionId: 'chat-1'
  })
  db.recordWaitingReply(id, { text: 'Sun–Thu', author: 'Ann', ts: TS })
  sync()
  return id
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

const message = {
  channel: 'DANN001',
  ts: TS,
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'UANN',
  venue: 'dm' as const,
  text: 'Can you check the label?',
  links: [],
  files: [],
  permalink: null,
  at: SAID
}
const card = { ...message, repoId: null, project: null, summary: '', byHand: true as const }
const key = hqIntakeKey(message)

/** One poll over the store: `marked` is what still carries the owner's 👾. */
const poll = (sightings = hqMarkSightings(), marked = [message]) => {
  const rows = () => db.listInbox({ includeDone: true, kind: HQ_INTAKE_KIND })
  const deps: HqSlackIntakeDeps = {
    read: (run) =>
      run({ marked: async () => ({ drafts: marked, complete: true }), mentioned: async () => [] }),
    raised: () => new Map(rows().map((row) => [row.dedupeKey ?? '', row.refId])),
    handled: () => hqIntakeOwnerHandled(rows()),
    guess: async () => ({ repoId: null, project: null, summary: '' }),
    sync: (kind, items) => void db.syncInboxKind(kind, items),
    sightings,
    reopen: (dedupeKey, after, taken) => void reopenHqIntake(runtime, 0, dedupeKey, after, taken),
    now: () => now
  }
  return pollHqSlackIntake(deps)
}

it('a manual card stays open until the owner decides', async () => {
  const id = answered()
  db.closeWaiting(id, 'resolved', 'the agent moved on')
  sync()
  const [held] = openCards(HQ_WAITING_REPLY_KIND)
  expect(readHqWaitingReplyRef(held?.refId ?? null)).toMatchObject({ waitingId: id, byHand: true })
  saved = { hqRouterMode: 'auto', hqRouterModeAt: now }
  sync()
  expect(openCards(HQ_WAITING_REPLY_KIND)).toHaveLength(1)
  expect(sent).toEqual([])
  expect(await passHqWaitingReply(passDeps(), id, TS)).toMatchObject({ ok: true })
  sync()
  expect(sent).toEqual(['chat-1'])
  expect(openCards(HQ_WAITING_REPLY_KIND)).toEqual([])

  db.addInboxItem({ ...hqIntakeBellItem(card), kind: HQ_INTAKE_KIND })
  hqCloseFinishedCards(
    {
      openCards: () => openCards(HQ_INTAKE_KIND),
      close: (item) => void db.markInboxDone(item, 'router-sent'),
      done: () => true,
      marked: () => false
    },
    { channel: message.channel, ts: TS, chat: 'chat-1', liveChat: 'chat-1' }
  )
  now += WEEK + 60_000
  await poll()
  expect(openCards(HQ_INTAKE_KIND)).toHaveLength(1)
  // The owner took his 👾 off: that is his decision too.
  await poll(undefined, [])
  expect(openCards(HQ_INTAKE_KIND)).toEqual([])
})

it('a closed question nobody shows any more raises no old answer', () => {
  saved = { hqRouterMode: 'auto', hqRouterModeAt: 0 }
  const id = answered()
  db.closeWaiting(id, 'resolved', 'done')
  sync()
  saved = { hqRouterMode: 'manual', hqRouterModeAt: now }
  sync()
  expect(openCards(HQ_WAITING_REPLY_KIND)).toEqual([])
})

it('a mark in manual brings its card back to the Router page', async () => {
  const id = answered()
  const mark = (at: number) => passHqMarkedAnswer(passDeps(), stored(id), id, TS, at)
  expect(await mark(now)).toBe('by-hand')
  now += 1_000
  skipHqWaitingReply(passDeps(), id, TS)
  expect(await mark(now + 1)).toBe('delivered')

  db.addInboxItem({ ...hqIntakeBellItem(card), kind: HQ_INTAKE_KIND })
  const [first] = openCards(HQ_INTAKE_KIND)
  db.markInboxDone(first!.id, 'skipped')
  const sightings = hqMarkSightings()
  sightings.pushed(key, now - 1)
  await poll(sightings)
  // Why: this 👾 is the one that raised the card before he skipped it.
  expect(openCards(HQ_INTAKE_KIND)).toEqual([])
  sightings.pushed(key, now + 5)
  now += 1_000
  await poll(sightings)
  await poll(sightings)
  const back = openCards(HQ_INTAKE_KIND)
  expect(back.map((item) => item.id)).toEqual([first!.id])
  expect(readHqIntake(back[0]?.refId ?? null)).toMatchObject({ ts: TS, byHand: true })
  now += 1_000
  db.markInboxDone(first!.id, 'skipped')
  await poll(sightings)
  expect(openCards(HQ_INTAKE_KIND)).toEqual([])
  expect(sent).toEqual([])
})

it('a 👾 put again after a restart brings a skipped answer back, the old one does not', async () => {
  const id = answered()
  now += 1_000
  skipHqWaitingReply(passDeps(), id, TS)
  const afterRestart = async (pushedAt: number) => {
    const sightings = hqMarkSightings()
    sightings.pushed(key, pushedAt)
    const states = new Map([[key, 'settled' as const]])
    return hqPassMarkedAnswers(
      {
        passAnswer: (waitingId, replyTs, place) =>
          passHqMarkedAnswer(
            passDeps(),
            stored(waitingId),
            waitingId,
            replyTs,
            place?.markedAfter ?? null
          ),
        now: () => now,
        sightings,
        answerMarks: {
          of: (mark) => states.get(mark) ?? null,
          mark: () => undefined,
          correct: () => undefined,
          started: () => true,
          start: () => undefined
        }
      },
      [message],
      [{ channel: message.channel, ts: TS, at: SAID, authorSlackId: null, waitingId: id }],
      WEEK
    )
  }
  expect([...(await afterRestart(now - 500))]).toEqual([])
  expect([...(await afterRestart(now + 500))]).toEqual([TS])
  expect(sent).toEqual([])
})
