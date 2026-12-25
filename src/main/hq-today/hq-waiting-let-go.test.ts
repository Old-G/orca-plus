import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { HqDmTalkLine } from '../../shared/hq-dm-burst'
import { hqAnswersNone } from '../../shared/hq-one-case'
import { HQ_INTAKE_KIND, readHqIntake } from '../../shared/hq-slack-intake'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { HqDmTalkState } from './hq-dm-owner-talk-store'
import type { HqCaseModel } from './hq-one-case-pass'
import { pollHqSlackIntake } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import {
  pollHqSlackWaitingReplies,
  type HqSlackWaitingDeps,
  type SlackReadMessage
} from './hq-slack-waiting-replies'
import { hqLetGoFile, type HqAnswersNone } from './hq-waiting-let-go'
import { hqMessageCards } from './hq-waiting-message-card'
import { ogeView } from './oge-view'

const T0 = 1_800_000_000_000
const MIN = 60_000
const DM = 'DANN001'
const stamp = (at: number) => ((T0 + at) / 1000).toFixed(6)
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((run) => run()))

const REMARK = 'У Боба на складе новая стажёрка по упаковке'
const ANSWER = 'Выгрузка лежит в общей папке'

/** Ann's DM read by both readers over one database: the request cards and the answers to our questions. */
function chat(none: HqAnswersNone | null = async (_questions, said) => said === REMARK) {
  let now = T0
  const db = new PulseDb(':memory:', { now: () => now })
  const folder = mkdtempSync(join(tmpdir(), 'hq-let-go-'))
  cleanup.push(
    () => db.close(),
    () => rmSync(folder, { recursive: true, force: true })
  )
  const ann = db.upsertPerson({ name: 'Ann', slackUserId: 'UANN' })
  const said: SlackReadMessage[] = []
  const marks = new Set<string>()
  const talk: HqDmTalkLine[] = []
  const file = join(folder, 'let-go.json')
  let store = hqLetGoFile(file)
  let model = none
  let sameCase: HqCaseModel | undefined
  let intakeOn = true
  let dmState: HqDmTalkState = { held: [], answered: {} }
  const dmStore = { read: () => dmState, write: (next: HqDmTalkState) => void (dmState = next) }
  const asked: { questions: readonly string[]; said: string }[] = []

  const draftOf = (one: SlackReadMessage): HqIntakeDraft => ({
    channel: DM,
    ts: one.ts,
    threadTs: one.threadTs ?? null,
    author: 'Ann',
    authorSlackId: 'UANN',
    venue: 'dm',
    text: one.text,
    links: [],
    files: [],
    permalink: null,
    at: Math.round(Number(one.ts) * 1000)
  })
  const intake = () =>
    pollHqSlackIntake({
      read: async (run) =>
        run({
          marked: async () => ({
            drafts: said.filter(({ ts }) => marks.has(ts)).map(draftOf),
            complete: true
          }),
          mentioned: async () =>
            said.map((one) => ({
              ...draftOf(one),
              directRequest: true as const,
              via: 'mention' as const,
              talk: [
                ...talk,
                ...said.map(({ ts, text, threadTs }) => ({
                  ts,
                  at: Math.round(Number(ts) * 1000),
                  root: threadTs ?? null,
                  mine: false,
                  text
                }))
              ]
            }))
        }),
      raised: () =>
        new Map(
          db
            .listInbox({ kind: HQ_INTAKE_KIND, includeDone: true })
            .flatMap((item) =>
              item.dedupeKey && item.doneAction !== 'gone' ? [[item.dedupeKey, item.refId]] : []
            )
        ),
      guess: async () => ({ repoId: null, project: null, summary: '' }),
      localRequests: () => true,
      slackAccount: () => 'a',
      ownerTalk: () => dmStore,
      ...(sameCase ? { sameCase } : {}),
      answers: () =>
        db.listWaitings().flatMap((one) =>
          one.replyTs
            ? [
                {
                  channel: DM,
                  authorSlackId: 'UANN',
                  at: Number(one.replyTs) * 1000,
                  ts: one.replyTs,
                  parts: one.replyParts ?? []
                }
              ]
            : []
        ),
      sync: (kind, items, seen) => void db.syncInboxKind(kind, items, seen),
      now: () => now
    })
  const deps: HqSlackWaitingDeps = {
    listOpen: () => db.listWaitings({ status: 'open' }),
    listTaken: () => db.listWaitings().filter((one) => !!one.replyTs),
    personSlackId: () => 'UANN',
    knownName: () => 'Ann',
    mechanical: () => true,
    isAnswer: async () => true,
    recordReply: db.recordWaitingReply.bind(db),
    letGo: () =>
      model
        ? {
            store,
            cards: () =>
              hqMessageCards(
                { pulseListInbox: (includeDone, by) => db.listInbox({ ...by, includeDone }) },
                dmState,
                now
              ),
            answersNone: async (questions, text, before) => {
              asked.push({ questions, said: text })
              return model!(questions, text, before)
            }
          }
        : undefined,
    now: () => now,
    read: async (run) =>
      run({
        owner: 'UOWNER',
        history: async () => said.filter((one) => !one.threadTs),
        replies: async (_channel, root) => said.filter((one) => one.threadTs === root),
        dmChannel: async () => DM,
        userName: async (id) => id,
        permalink: async () => null
      })
  }
  return {
    db,
    asked,
    ask: (title: string, at = -60 * MIN) =>
      db.addWaiting({
        title,
        direction: 'on-them',
        source: 'agent',
        sourceRef: `slack:${DM}:${stamp(at)}`,
        personId: ann.id,
        allowDuplicate: true
      }).id,
    says: (at: number, text: string, threadTs: string | null = null) => {
      const old = said.findIndex(({ ts }) => ts === stamp(at))
      const one = { ts: stamp(at), user: 'UANN', text, threadTs, bot: false }
      said.splice(old === -1 ? said.length : old, 1, one)
    },
    ownerWrites: (at: number) =>
      void talk.push({
        ts: stamp(at),
        at: T0 + at,
        root: null,
        mine: true,
        hand: true,
        text: 'ого'
      }),
    /** The owner's line as the reader of answers sees it. */
    ownerSays: (at: number, text: string) =>
      void said.push({ ts: stamp(at), user: 'UOWNER', text, threadTs: null, bot: false }),
    mark: (at: number) => void marks.add(stamp(at)),
    setModel: (next: HqAnswersNone) => void (model = next),
    setCase: (next: HqCaseModel) => void (sameCase = next),
    stopIntake: () => void (intakeOn = false),
    startIntake: () => void (intakeOn = true),
    /** What a restart leaves: the file and the database. */
    restart: () => void (store = hqLetGoFile(file)),
    run: async (at: number) => {
      now = T0 + at
      if (intakeOn) {
        await intake()
      }
      await pollHqSlackWaitingReplies(deps)
      if (intakeOn) {
        await intake()
      }
    },
    reply: (id: string) => db.getWaiting(id)?.reply ?? null,
    cards: () =>
      db
        .listInbox({ kind: HQ_INTAKE_KIND })
        .flatMap((item) => readHqIntake(item.refId)?.text.split('\n') ?? [])
  }
}

const silent: HqAnswersNone = async () => null

it('an answer closes its question as before and leaves no card', async () => {
  const ann = chat()
  const id = ann.ask('Где выгрузка?')
  ann.says(MIN, ANSWER)
  await ann.run(3 * MIN)
  expect(ann.reply(id)).toBe(`Ann: ${ANSWER}`)
  expect(ann.cards()).toEqual([])
})

it('a remark about something else answers none of several questions and stays on a card, Old and OGE', async () => {
  const ann = chat()
  const ids = [ann.ask('Где выгрузка?'), ann.ask('Доступ для Acme выдан?')]
  ann.says(MIN, REMARK)
  for (const at of [3, 4, 5, 20]) {
    await ann.run(at * MIN)
  }
  expect(ids.map(ann.reply)).toEqual([null, null])
  expect(ann.cards()).toEqual([REMARK])
  expect(ann.asked).toHaveLength(1)
  expect(ann.asked[0].questions).toHaveLength(2)
  const items = ann.db.listInbox({ kind: HQ_INTAKE_KIND })
  const talks = [{ id: 'a', cards: ['i1'], needs: 'unsure' as const }]
  for (const view of [null, { ok: true as const, talks, hints: {} }]) {
    expect(ogeView(items, view).rows.map(({ refId }) => readHqIntake(refId)?.text)).toEqual([
      REMARK
    ])
  }
  ann.says(21 * MIN, ANSWER)
  await ann.run(23 * MIN)
  expect(ids.map(ann.reply)).toEqual([`Ann: ${ANSWER}`, null])
  expect(ann.cards()).toEqual([REMARK])
})

it('with no answer of the model the message is read as before', async () => {
  const ann = chat(silent)
  const before = chat(null)
  const [id, same] = [ann, before].map((one) => one.ask('Где выгрузка?'))
  for (const one of [ann, before]) {
    one.says(MIN, 'Она лежит в общей папке')
    await one.run(3 * MIN)
  }
  expect(ann.db.listInbox().length).toBe(before.db.listInbox().length)
  expect(ann.reply(id)).toBe(before.reply(same))
})

it('a message let go stays so over a restart with a silent model, and when a question beside it closes', async () => {
  const ann = chat()
  const [first, second] = [ann.ask('Где выгрузка?'), ann.ask('Доступ для Acme выдан?')]
  ann.says(MIN, REMARK)
  await ann.run(3 * MIN)
  ann.setModel(silent)
  ann.restart()
  ann.db.closeWaiting(second, 'resolved', 'done')
  await ann.run(60 * MIN)
  expect(ann.reply(first)).toBeNull()
  expect(ann.cards()).toEqual([REMARK])
})

it('a restart while the model is asked loses nothing: it is asked again', async () => {
  const ann = chat(() => new Promise(() => {}))
  const id = ann.ask('Где выгрузка?')
  ann.says(MIN, REMARK)
  void ann.run(3 * MIN)
  await expect.poll(() => ann.asked.length).toBe(1)
  ann.restart()
  ann.setModel(async () => true)
  await ann.run(4 * MIN)
  expect(ann.reply(id)).toBeNull()
  expect(ann.cards()).toEqual([REMARK])
})

it('a remark edited into the answer is read again', async () => {
  const ann = chat()
  const id = ann.ask('Где выгрузка?')
  ann.says(MIN, REMARK)
  await ann.run(3 * MIN)
  ann.says(MIN, ANSWER)
  await ann.run(5 * MIN)
  expect(ann.reply(id)).toBe(`Ann: ${ANSWER}`)
})

it('a message with no card of its own is never let go', async () => {
  const off = chat(async () => true)
  const id = off.ask('Где выгрузка?')
  off.stopIntake()
  off.says(MIN, ANSWER)
  await off.run(3 * MIN)
  expect(off.reply(id)).toBeNull()
  await off.run(8 * MIN)
  expect(off.reply(id)).toBe(`Ann: ${ANSWER}`)

  const hidden = chat(async () => true)
  const other = hidden.ask('Где выгрузка?')
  hidden.setCase(
    async ({ fresh }) => new Map(fresh.map(({ id: one }) => [one, { same: null, talk: true }]))
  )
  hidden.ownerWrites(-30 * MIN)
  hidden.says(MIN, ANSWER)
  await hidden.run(3 * MIN)
  await hidden.run(30 * MIN)
  expect(hidden.cards()).toEqual([])
  expect(hidden.reply(other)).toBe(`Ann: ${ANSWER}`)
})

it('what a person adds to their own question goes with it, even with a silent model', async () => {
  const ann = chat(silent)
  ann.setCase(async () => null)
  const id = ann.ask('Где выгрузка?')
  const root = stamp(-60 * MIN)
  ann.says(MIN, 'Говорить тебе о новых сотрудниках?', root)
  ann.says(2.5 * MIN, 'в январе придёт ещё одна', root)
  await ann.run(4 * MIN)
  expect(ann.reply(id)).toBeNull()
  expect(ann.cards()).toEqual(['Говорить тебе о новых сотрудниках?', 'в январе придёт ещё одна'])

  ann.says(5 * MIN, 'А когда созвон?', root)
  ann.says(6 * MIN, ANSWER, root)
  await ann.run(8 * MIN)
  expect(ann.reply(id)).toBe(`Ann: ${ANSWER}`)
})

it('an answer right after the person’s own question still reaches the chat', async () => {
  const ann = chat(async () => false)
  const id = ann.ask('Где выгрузка?')
  const root = stamp(-60 * MIN)
  ann.says(MIN, 'Тебе за какой месяц?', root)
  ann.says(2.5 * MIN, 'Нашла и положила куда просили', root)
  await ann.run(4 * MIN)
  expect(ann.reply(id)).toBe('Ann: Нашла и положила куда просили')
})

it('a remark still without a card is not lost when the answer comes after it', async () => {
  const ann = chat()
  const id = ann.ask('Где выгрузка?')
  ann.stopIntake()
  ann.says(MIN, REMARK)
  await ann.run(3 * MIN)
  expect(ann.reply(id)).toBeNull()
  ann.ownerSays(3.2 * MIN, 'Понял')
  ann.says(3.5 * MIN, ANSWER)
  await ann.run(5 * MIN)
  expect(ann.reply(id)).toContain(ANSWER)
  expect(ann.reply(id)).toContain(REMARK)
})

it('a remark before the answers to two questions goes to neither chat and stays on its card', async () => {
  const ann = chat()
  const [first, second] = [ann.ask('Где выгрузка?'), ann.ask('Доступ для Acme выдан?', -50 * MIN)]
  ann.stopIntake()
  ann.says(MIN, REMARK)
  ann.says(1.5 * MIN, ANSWER, stamp(-60 * MIN))
  ann.says(1.7 * MIN, 'Доступ выдан вчера', stamp(-50 * MIN))
  await ann.run(4 * MIN)
  expect([first, second].map(ann.reply)).toEqual([`Ann: ${ANSWER}`, 'Ann: Доступ выдан вчера'])
  ann.startIntake()
  await ann.run(5 * MIN)
  expect(ann.cards()).toEqual([REMARK])
  expect([first, second].map(ann.reply)).toEqual([`Ann: ${ANSWER}`, 'Ann: Доступ выдан вчера'])
})

it('a remark in the thread of one of two answers goes with that answer alone', async () => {
  const ann = chat()
  const [first, second] = [ann.ask('Где выгрузка?'), ann.ask('Доступ для Acme выдан?', -50 * MIN)]
  ann.stopIntake()
  ann.says(MIN, REMARK, stamp(-60 * MIN))
  ann.says(2.5 * MIN, ANSWER, stamp(-60 * MIN))
  ann.says(2.7 * MIN, 'Доступ выдан вчера', stamp(-50 * MIN))
  await ann.run(5 * MIN)
  expect(ann.reply(first)).toContain(REMARK)
  expect(ann.reply(second)).toBe('Ann: Доступ выдан вчера')
})

it('a 👾 on a message let go gives its card', async () => {
  const ann = chat()
  const id = ann.ask('Где выгрузка?')
  ann.says(MIN, REMARK)
  ann.mark(MIN)
  await ann.run(3 * MIN)
  await ann.run(4 * MIN)
  expect(ann.reply(id)).toBeNull()
  expect(ann.cards()).toEqual([REMARK])
})

it('only a sure «none» of the model counts', () => {
  const said = (choice: string, share: number) => ({
    answers: { about: { choice, probabilities: { [choice]: share } } }
  })
  expect(hqAnswersNone(said('none', 0.8))).toBe(true)
  expect(hqAnswersNone(said('none', 0.79))).toBe(false)
  expect(hqAnswersNone(said('q1', 0.99))).toBe(false)
  expect(hqAnswersNone(null)).toBeNull()
  expect(hqAnswersNone({ answers: {} })).toBeNull()
})
