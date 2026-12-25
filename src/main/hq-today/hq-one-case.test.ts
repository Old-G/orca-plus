import { afterEach, expect, it } from 'vitest'
import { hqCardFromThread } from '../../shared/hq-card-from-thread'
import { hqThreadMessageIds } from '../../shared/hq-dm-burst-parts'
import type { HqDmTalkLine } from '../../shared/hq-dm-burst'
import {
  hqCaseFallbackAnswer,
  hqCaseJevAnswer,
  type HqCaseAsk,
  type HqCaseVerdict
} from '../../shared/hq-one-case'
import type { PulseInboxItem } from '../../shared/pulse-types'
import {
  hqIntakeBellItem,
  hqIntakeKey,
  hqIntakePrompt,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { bindIncomingHold } from './hq-incoming-hold'
import type { HqDmTalkState, HqDmTalkStore } from './hq-dm-owner-talk-store'
import type { HqCaseModel } from './hq-one-case-pass'
import { pollHqSlackIntake, type HqIntakeAnswer } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import { rowMovedOn, withEveryLine } from './oge-actions'
import { ogeView } from './oge-view'

const T0 = 1792600100
const MIN = 60
const DAY = 1440 * MIN
const tsOf = (at: number) => `${T0 + at}.000100`
type Row = { refId: string; done?: true }

/** Ann's DM over a while: rows live between polls as in the inbox, a line with `mine` is the owner's own. */
function dm(model?: HqCaseModel) {
  const rows = new Map<string, Row>()
  const said: HqIntakeDraft[] = []
  const owner: HqDmTalkLine[] = []
  const marks = new Set<string>()
  const notes: string[] = []
  const inChat = new Set<string>()
  const answers: HqIntakeAnswer[] = []
  let marksFail = false
  let state: HqDmTalkState = { held: [], answered: {} }
  let store: HqDmTalkStore = { read: () => state, write: (next) => void (state = next) }
  let asked = 0
  const ann = (at: number, text: string, extra: Partial<HqIntakeDraft> = {}) => {
    const old = said.findIndex((one) => one.ts === tsOf(at))
    said.splice(old === -1 ? said.length : old, old === -1 ? 0 : 1, {
      channel: 'D0ANN01',
      ts: tsOf(at),
      threadTs: null,
      author: 'Ann',
      authorSlackId: 'UANN',
      venue: 'dm',
      directRequest: true,
      via: 'mention',
      text,
      links: [],
      files: [],
      permalink: null,
      at: (T0 + at) * 1000,
      ...extra
    })
  }
  const poll = async (at: number) => {
    const now = (T0 + at) * 1000
    const sent = said.filter((one) => one.at <= now)
    const found = sent.filter((one) => now - one.at <= 120 * MIN * 1000)
    const talk = [
      ...owner,
      ...sent.map(({ ts, at: when, threadTs, text }) => ({
        ts,
        at: when,
        root: threadTs,
        mine: false,
        text
      }))
    ].filter((line) => line.at <= now)
    await pollHqSlackIntake({
      read: async (run) =>
        run({
          marked: async () => {
            if (marksFail) {
              throw new Error('reactions were not read')
            }
            return {
              drafts: sent
                .filter(({ ts }) => marks.has(ts))
                .map(({ directRequest: _direct, via: _via, ...one }) => one),
              complete: true
            }
          },
          mentioned: async () => found.map((one) => ({ ...one, talk }))
        }),
      raised: () => new Map([...rows].map(([key, { refId }]) => [key, refId])),
      handled: () => new Set([...rows].filter(([, row]) => row.done).map(([key]) => key)),
      guess: async () => ({ repoId: null, project: null, summary: '' }),
      localRequests: () => true,
      aiHas: ({ ts }) => inChat.has(ts),
      answers: () => answers,
      addDirect: (card) =>
        void rows.set(hqIntakeKey(card), { refId: hqIntakeBellItem(card).refId ?? '' }),
      slackAccount: () => 'a',
      ownerTalk: () => store,
      ...(model
        ? {
            sameCase: async (ask: HqCaseAsk) => {
              asked += 1
              return model(ask)
            }
          }
        : {}),
      // The thread of `tsOf(-500)` is one the owner closed himself.
      threadState: ({ threadTs }) => ({
        handled: threadTs === tsOf(-500),
        waiting: false,
        ours: []
      }),
      noteMark: (_key, outcome) => void notes.push(outcome),
      sync: (_kind, items) => {
        const want = new Map(items.map((item) => [item.dedupeKey ?? '', item]))
        for (const [key, row] of rows) {
          if (!row.done && !want.has(key)) {
            rows.delete(key)
          }
        }
        for (const [key, item] of want) {
          const row = rows.get(key)
          if (!row || (!row.done && item.replaces)) {
            rows.set(key, { refId: item.refId ?? '' })
          }
        }
      },
      now: () => now
    }).catch((error: unknown) => {
      if (!marksFail) {
        throw error
      }
    })
  }
  const open = (): HqIntake[] =>
    [...rows.values()].filter((row) => !row.done).flatMap((row) => readHqIntake(row.refId) ?? [])
  return {
    ann,
    me: (at: number, text: string) =>
      void owner.push({
        ts: tsOf(at),
        at: (T0 + at) * 1000,
        root: null,
        mine: true,
        hand: true,
        text
      }),
    mark: (at: number) => void marks.add(tsOf(at)),
    marksFail: (on: boolean) => void (marksFail = on),
    chatTakes: (at: number) => void inChat.add(tsOf(at)),
    answers: (at: number) =>
      void answers.push({
        channel: 'D0ANN01',
        authorSlackId: 'UANN',
        at: (T0 + at) * 1000,
        ts: tsOf(at)
      }),
    skip: (at: number) => {
      rows.get(hqIntakeKey({ channel: 'D0ANN01', ts: tsOf(at) }))!.done = true
    },
    /** What a restart leaves: the file, not the memory of what the model said. */
    restart: () => {
      store = { ...store }
    },
    poll,
    open,
    texts: () => open().map((card) => card.text.split('\n')),
    notes,
    asked: () => asked
  }
}

/** The model of a test: `text → the text it belongs with`, or «talk». */
const says =
  (about: Record<string, string>): HqCaseModel =>
  async ({ cards, fresh }) =>
    new Map<string, HqCaseVerdict>(
      fresh.map(({ id, draft }) => {
        const to = about[draft.text]
        const home = [...cards, ...fresh].find((one) => to && one.draft.text.includes(to))
        return [id, { same: home?.id ?? null, talk: to === 'talk' }]
      })
    )

it('a day of one person is a card per matter, and every request is seen in full', async () => {
  const day: [number, string][] = [
    [0, 'Почему в отчёте пусто у Боба?'],
    [15 * MIN, 'это новый сотрудник, его добавили вчера'],
    [30 * MIN, 'остальные колонки считаются, кроме этой'],
    [60 * MIN, 'Можешь проверить, отвечает ли бот на смс?'],
    [75 * MIN, 'таких писем двадцать в день'],
    [90 * MIN, 'в январе придёт ещё один, говорить ли тебе о новых?'],
    [120 * MIN, 'Сколько писем закрылось за ноябрь?'],
    [135 * MIN, 'это нужно для премий']
  ]
  const about = {
    [day[1][1]]: 'отчёте',
    [day[2][1]]: 'отчёте',
    [day[4][1]]: 'смс',
    [day[5][1]]: 'отчёте',
    [day[7][1]]: 'ноябрь'
  }
  const cardsWith = async (model?: HqCaseModel) => {
    const chat = dm(model)
    day.forEach(([at, text]) => chat.ann(at, text))
    for (const [at] of day) {
      await chat.poll(at + 1)
      await chat.poll(at + 5 * MIN)
    }
    return chat
  }
  expect((await cardsWith()).open().length).toBeGreaterThan(5)
  const chat = await cardsWith(says(about))
  const line = (...rows: number[]) => rows.map((row) => day[row][1])
  expect(chat.texts()).toEqual([line(0, 1, 2, 5), line(3, 4), line(6, 7)])
  // A question per new message, not per poll.
  expect(chat.asked()).toBeLessThanOrEqual(day.length)
})

it('24.12: a task asked for under another line is seen, and a new question has a card of its own', async () => {
  const chat = dm(says({ 'создай задачу на Боба': 'репозитории' }))
  chat.ann(0, 'Боб добавил все репозитории в проверку')
  await chat.poll(5 * MIN)
  chat.ann(6 * MIN, 'создай задачу на Боба')
  await chat.poll(7 * MIN)
  chat.ann(12 * MIN, 'а что за программа для диктовки у тебя?')
  await chat.poll(13 * MIN)
  expect(chat.texts()).toEqual([
    ['Боб добавил все репозитории в проверку', 'создай задачу на Боба'],
    ['а что за программа для диктовки у тебя?']
  ])
})

const remark = async (model: HqCaseModel) => {
  const chat = dm(model)
  chat.me(-30, 'смотри какой закат')
  chat.ann(0, 'красиво получилось')
  await chat.poll(1)
  await chat.poll(20 * MIN)
  return chat
}
const TALK = says({ 'красиво получилось': 'talk' })

it('a remark has no card, a restart does not raise it, new words in it do', async () => {
  const chat = await remark(TALK)
  expect(chat.open()).toEqual([])
  expect(chat.notes.join()).toContain('no card: a remark')
  chat.restart()
  const before = chat.asked()
  await chat.poll(21 * MIN)
  expect(chat.open()).toEqual([])
  expect(chat.asked()).toBe(before)
  chat.ann(0, 'красиво получилось, пришли мне файл')
  await chat.poll(22 * MIN)
  expect(chat.texts()).toEqual([['красиво получилось, пришли мне файл']])
})

it.each<[string, HqCaseModel]>([
  ['no answer', async () => null],
  ['an answer about none of them', async () => new Map()],
  [
    'an error',
    async () => {
      throw new Error('timeout')
    }
  ]
])('%s of the model shows the message', async (_, model) => {
  expect((await remark(model)).texts()).toEqual([['красиво получилось']])
})

it('a 👾 on a remark left without a card gives it one', async () => {
  const chat = await remark(TALK)
  chat.mark(0)
  await chat.poll(21 * MIN)
  expect(chat.texts()).toEqual([['красиво получилось']])
})

const joinedCard = async (extra: Partial<HqIntakeDraft> = {}, text = 'нужен до пятницы') => {
  const chat = dm(says({ [text]: 'договор' }))
  chat.ann(0, 'Посмотри договор с Acme')
  await chat.poll(1)
  chat.ann(20 * MIN, text, extra)
  await chat.poll(21 * MIN)
  return chat
}

it.each([
  ['the line that joined', 20 * MIN],
  ['the first line of the card', 0]
])('a 👾 on %s loses no line', async (_, at) => {
  const chat = await joinedCard()
  expect(chat.texts()).toHaveLength(1)
  chat.mark(at)
  for (const now of [22, 23, 40]) {
    await chat.poll(now * MIN)
    expect(chat.texts().toSorted()).toEqual([['Посмотри договор с Acme'], ['нужен до пятницы']])
  }
})

it('nothing joins a card under a 👾', async () => {
  const chat = dm(says({ 'нужен до пятницы': 'договор' }))
  chat.ann(0, 'Посмотри договор с Acme')
  chat.mark(0)
  await chat.poll(1)
  chat.ann(20 * MIN, 'нужен до пятницы')
  await chat.poll(21 * MIN)
  expect(chat.texts()).toEqual([['Посмотри договор с Acme'], ['нужен до пятницы']])
})

it('a card closed while the model is asked leaves the new line a card of its own', async () => {
  const chat = dm(async (ask) => {
    if (ask.cards.length) {
      chat.skip(0)
    }
    return says({ 'нужен до пятницы': 'договор' })(ask)
  })
  chat.ann(0, 'Посмотри договор с Acme')
  await chat.poll(1)
  chat.ann(20 * MIN, 'нужен до пятницы')
  await chat.poll(21 * MIN)
  await chat.poll(22 * MIN)
  expect(chat.texts()).toEqual([['нужен до пятницы']])
})

it('a closed card takes its joined lines along, and the next line starts a new one', async () => {
  const chat = await joinedCard()
  chat.skip(0)
  chat.ann(50 * MIN, 'Как дела с отпуском Боба?')
  await chat.poll(51 * MIN)
  expect(chat.texts()).toEqual([['Как дела с отпуском Боба?']])
})

it('a line too long for the card is shown apart, not cut', async () => {
  const long = 'а'.repeat(3990)
  const chat = await joinedCard({}, long)
  expect(chat.texts()).toEqual([['Посмотри договор с Acme'], [long]])
})

it('a line of another thread keeps its place, and only the owner sends the card', async () => {
  const chat = await joinedCard({ threadTs: tsOf(-500) })
  const [card] = chat.open()
  expect(card).toMatchObject({ noStart: true, more: [tsOf(20 * MIN)] })
  expect(card.dmParts).toMatchObject([
    { ts: tsOf(0) },
    { ts: tsOf(20 * MIN), threadTs: tsOf(-500), joined: true }
  ])
  expect(card.dmParts?.[0]).not.toHaveProperty('joined')
})

afterEach(() => bindIncomingHold(undefined))
const manual = (on = true) => bindIncomingHold({ active: () => on, held: () => false })
const HEAD = 'Посмотри договор с Acme'
const NEXT = 'и ещё пришли по договору смету'

/** A card the poll no longer writes on takes no line: the line would be on no card at all. */
it.each<[string, (chat: ReturnType<typeof dm>) => void, string[][]]>([
  ['a chat has its first message', (chat) => chat.chatTakes(0), [[HEAD], [NEXT]]],
  ['its first message answers a waiting', (chat) => chat.answers(0), [[NEXT]]],
  ['the incoming review holds it', () => manual(), [[HEAD], [NEXT]]],
  [
    'it was held before the return to Auto',
    () => bindIncomingHold({ active: () => false, held: () => true }),
    [[HEAD], [NEXT]]
  ]
])('a line does not join a card when %s', async (_, happens, expected) => {
  const chat = dm(says({ [NEXT]: 'договор' }))
  chat.ann(0, HEAD)
  await chat.poll(1)
  happens(chat)
  // Past the two hours a search reaches back: the poll sees the new line alone.
  chat.ann(180 * MIN, NEXT)
  for (const at of [181, 182]) {
    await chat.poll(at * MIN)
    expect(chat.texts()).toEqual(expected)
  }
})

it('a card past its week takes no new line and keeps the one it has', async () => {
  const chat = dm(says({ 'нужен до пятницы': 'договор', [NEXT]: 'договор' }))
  chat.ann(0, HEAD)
  await chat.poll(1)
  chat.ann(7 * DAY - 10 * MIN, 'нужен до пятницы')
  await chat.poll(7 * DAY - 9 * MIN)
  const joined = [[HEAD, 'нужен до пятницы']]
  expect(chat.texts()).toEqual(joined)
  await chat.poll(7 * DAY + MIN)
  expect(chat.texts()).toEqual(joined)
  chat.ann(7 * DAY + 20 * MIN, NEXT)
  await chat.poll(7 * DAY + 21 * MIN)
  expect(chat.texts()).toEqual([...joined, [NEXT]])
  // The card can no longer show an edit, so the new words come up on their own.
  chat.ann(7 * DAY - 10 * MIN, 'нужен сегодня, позвони мне')
  await chat.poll(7 * DAY + 22 * MIN)
  expect(chat.texts()).toContainEqual(['нужен сегодня, позвони мне'])
})

it('with the reactions unread a new line is seen at once, and nothing settled comes up again', async () => {
  const chat = await remark(TALK)
  chat.ann(30 * MIN, HEAD)
  await chat.poll(31 * MIN)
  const model = dm(says({ 'нужен до пятницы': 'договор', [NEXT]: 'договор' }))
  model.ann(0, HEAD)
  await model.poll(1)
  model.ann(20 * MIN, 'нужен до пятницы')
  await model.poll(21 * MIN)
  for (const one of [chat, model]) {
    one.marksFail(true)
    one.ann(40 * MIN, NEXT)
    await one.poll(41 * MIN)
  }
  expect(chat.texts()).toEqual([[HEAD], [NEXT]])
  expect(model.texts()).toEqual([[HEAD, 'нужен до пятницы'], [NEXT]])
  model.marksFail(false)
  await model.poll(42 * MIN)
  expect(model.texts()).toEqual([[HEAD, 'нужен до пятницы'], [NEXT]])
})

it('under the incoming review the cards are those without the pass, and a joined one stays', async () => {
  const day = async (model?: HqCaseModel) => {
    const chat = dm(model)
    chat.me(-30, 'смотри какой закат')
    chat.ann(0, 'красиво получилось')
    chat.ann(10 * MIN, HEAD)
    chat.ann(20 * MIN, 'нужен до пятницы')
    chat.ann(22 * MIN, 'там две страницы', { threadTs: tsOf(20 * MIN) })
    for (const at of [1, 11, 21, 23, 40]) {
      await chat.poll(at * MIN)
    }
    return chat
  }
  const about = {
    'красиво получилось': 'talk',
    'нужен до пятницы': 'договор',
    'там две страницы': 'договор'
  }
  manual()
  const plain = await day()
  const held = await day(says(about))
  expect(held.texts()).toEqual(plain.texts())
  expect(held.asked()).toBe(0)
  manual(false)
  const chat = await joinedCard()
  const before = chat.texts()
  manual()
  await chat.poll(30 * MIN)
  expect(chat.texts()).toEqual(before)
})

it.each([
  ['a line of another place goes to the chat with the thread of the first', tsOf(-900)],
  ['a line of the same thread is not told twice', tsOf(-700)]
])('%s', async (_, threadTs) => {
  const chat = dm(says({ 'нужен до пятницы': 'договор' }))
  chat.ann(0, HEAD, { threadTs: tsOf(-700) })
  await chat.poll(1)
  chat.ann(20 * MIN, 'нужен до пятницы', { threadTs })
  await chat.poll(21 * MIN)
  const [card] = chat.open()
  expect(card.more).toHaveLength(1)
  const own = hqThreadMessageIds(card)
  const lines = [`Ann: ${HEAD}`, ...(own.length > 1 ? ['Ann: нужен до пятницы'] : [])]
  const thread = hqCardFromThread(card, { lines, links: [], read: own })
  const prompt = hqIntakePrompt(thread, { projectName: null, note: '' })
  const rows = [{ id: 'i1', refId: hqIntakeBellItem(card).refId ?? null, intake: card }]
  // The old router names no rows; OGE names the one.
  for (const shown of [[], rows]) {
    expect(withEveryLine(prompt, card, shown).split('нужен до пятницы')).toHaveLength(2)
    const whole = hqIntakePrompt(card, { projectName: null, note: '' })
    expect(withEveryLine(whole, card, shown)).toBe(whole)
  }
})

it('a first line found later to answer a waiting leaves the lines that joined it', async () => {
  const chat = await joinedCard()
  chat.answers(0)
  for (const at of [200, 201]) {
    await chat.poll(at * MIN)
    expect(chat.texts()).toEqual([['нужен до пятницы']])
  }
})

it.each<[string, (chat: ReturnType<typeof dm>) => void]>([
  ['the reactions are unread', (chat) => chat.marksFail(true)],
  ['the incoming review is on', () => manual()]
])('a line right after a joined one is a card of its own while %s', async (_, happens) => {
  const chat = await joinedCard()
  happens(chat)
  chat.ann(22 * MIN, 'и позвони Бобу')
  for (const at of [23, 24]) {
    await chat.poll(at * MIN)
    expect(chat.texts()).toEqual([[HEAD, 'нужен до пятницы'], ['и позвони Бобу']])
  }
})

const itemOf = (card: HqIntake): PulseInboxItem => {
  const bell = hqIntakeBellItem(card)
  return {
    id: 'i1',
    kind: bell.kind,
    title: bell.title,
    body: bell.body ?? null,
    urgency: 'urgent',
    refKind: bell.refKind ?? null,
    refId: bell.refId ?? null,
    actions: bell.actions ?? [],
    dedupeKey: bell.dedupeKey ?? null,
    createdAt: card.at,
    readAt: null,
    doneAt: null,
    doneAction: null
  }
}

it('the old router and OGE draw the joined card as the same one row, every line in it', async () => {
  const row = itemOf((await joinedCard()).open()[0])
  const talks = [{ id: 'a', cards: ['i1'], needs: 'unsure' as const }]
  for (const answer of [null, { ok: true as const, talks, hints: {} }]) {
    const { rows } = ogeView([row], answer)
    expect(rows).toHaveLength(1)
    expect(readHqIntake(rows[0].refId)).toEqual(readHqIntake(row.refId))
    expect(rows[0].body).toBe(row.body)
  }
})

it('with the old router a press on a card that grew since is refused, on the same card it is not', async () => {
  const chat = dm(says({ 'нужен до пятницы': 'договор' }))
  chat.ann(0, 'Посмотри договор с Acme')
  await chat.poll(1)
  const before = itemOf(chat.open()[0])
  chat.ann(20 * MIN, 'нужен до пятницы')
  await chat.poll(21 * MIN)
  const now = itemOf(chat.open()[0])
  expect(rowMovedOn(now, before.refId)).toBe(true)
  expect(rowMovedOn(now, now.refId)).toBe(false)
})

/** What the model's share lets a message do: `same` with the card, or null. */
const joins = (text: string, threadTs: string | null, share: number, hidden = 0) => {
  const line = (at: number, words: string, root: string | null) => ({
    channel: 'D0ANN01',
    ts: tsOf(at),
    threadTs: root,
    author: 'Ann',
    authorSlackId: 'UANN',
    venue: 'dm' as const,
    text: words,
    links: [],
    files: [],
    at: (T0 + at) * 1000
  })
  const ask: HqCaseAsk = {
    author: 'Ann',
    talk: [
      { ts: tsOf(50), at: (T0 + 50) * 1000, root: null, mine: true, hand: true, text: 'привет' }
    ],
    cards: [{ id: 'card1', draft: line(0, 'Посмотри договор с Acme', null) }],
    fresh: [{ id: 'm1', draft: line(60, text, threadTs) }]
  }
  const response = {
    answers: {
      same_m1: { choice: 'card1', probabilities: { card1: share } },
      ...(hidden ? { talk_m1: { choice: 'talk', probabilities: { talk: hidden } } } : {})
    }
  }
  return {
    jev: hqCaseJevAnswer(response, ask).get('m1'),
    small: hqCaseFallbackAnswer('{"m1":"card1"}', ask).get('m1')
  }
}

it('a request joins only in its own place and on a sure answer; a remark on a likely one', () => {
  expect(joins('можно тебя набрать?', null, 0.95).jev?.same).toBe('card1')
  expect(joins('можно тебя набрать?', null, 0.7).jev?.same).toBeNull()
  expect(joins('можно тебя набрать?', tsOf(-900), 0.99).jev?.same).toBeNull()
  expect(joins('нужен до пятницы', tsOf(-900), 0.7).jev?.same).toBe('card1')
  expect(joins('нужен до пятницы', null, 0.5).jev?.same).toBeNull()
  // The small model names no certainty: it joins a remark, and never a request.
  expect(joins('нужен до пятницы', null, 1).small).toEqual({ same: 'card1', talk: false })
  expect(joins('можно тебя набрать?', null, 1).small).toEqual({ same: null, talk: false })
})

it.each([
  'Посмотришь договор? там две страницы и подпись нужна до конца этой недели',
  'пришли мне файл',
  'это работает?',
  'смотри https://acme.test/1',
  'DEV-42 упала'
])('«%s» is never taken for a remark, whatever the model says', (text) => {
  expect(joins(text, null, 0, 1).jev?.talk).toBe(false)
  expect(joins('красиво получилось', null, 0, 1).jev?.talk).toBe(true)
})
