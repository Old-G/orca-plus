import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HqDmTalkLine } from '../../shared/hq-dm-burst'
import { hqAnsweredByHand } from '../../shared/hq-answered-by-hand'
import { hqIntakeKey, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { hqDmTalkFiles } from './hq-dm-owner-talk-store'
import type { HqIntakeAnswer } from './hq-intake-answers'
import { pollHqSlackIntake, type HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

// Seconds after T0; the owner writes by hand unless a line says otherwise.
const T0 = 1792600100
const ROOT = `${T0 - 900}.000100`
const MIN = 60
type Line = [at: number, text: string, extra?: Partial<HqDmTalkLine>]

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hq-owner-talk-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const tsOf = (at: number) => `${T0 + at}.000100`
const his = ([at, text, extra]: Line): HqDmTalkLine => ({
  ts: tsOf(at),
  at: (T0 + at) * 1000,
  root: ROOT,
  mine: true,
  hand: true,
  text,
  ...extra
})

function ann(at: number, text: string, extra: Partial<HqIntakeDraft> = {}): HqIntakeDraft {
  return {
    channel: 'D0ANN01',
    ts: tsOf(at),
    threadTs: ROOT,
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
  }
}

async function poll(
  now: number,
  hers: HqIntakeDraft[],
  owner: Line[],
  more: Partial<HqSlackIntakeDeps> & { quick?: boolean } = {}
) {
  const sent = hers.filter((draft) => draft.at <= (T0 + now) * 1000)
  const talk = [
    ...owner.map(his),
    ...hers.map((draft) => ({
      ts: draft.ts,
      at: draft.at,
      root: draft.threadTs,
      mine: false,
      text: draft.text
    }))
  ].filter((line) => line.at <= (T0 + now) * 1000)
  const items: PulseBellInput[] = []
  const wakes: number[] = []
  const { quick = false, ...deps } = more
  await pollHqSlackIntake(
    {
      read: async (run) =>
        run({
          marked: async () => ({ drafts: [], complete: true }),
          mentioned: async () => sent.map((draft) => ({ ...draft, talk }))
        }),
      raised: () => new Map(),
      guess: async () => ({ repoId: null, project: null, summary: '' }),
      sync: (_kind, synced) => void items.push(...synced),
      wakeDmAt: (at) => void wakes.push(at / 1000 - T0),
      now: () => (T0 + now) * 1000,
      ...deps
    },
    { quick }
  )
  const cards = items.map((item) => JSON.parse(item.refId ?? '{}') as HqIntake)
  return {
    texts: cards.map((card) => card.text),
    wakes,
    manual: cards.map((card) => !!card.ownerSpoke),
    quiet: cards
      .filter((card) => hqAnsweredByHand(readHqIntake(JSON.stringify(card))!))
      .map((card) => card.text),
    raises: items.flatMap((item) => (item.raise ? [item.raise] : [])),
    raised: () => new Map(cards.map((card) => [hqIntakeKey(card), JSON.stringify(card)]))
  }
}

const texts = async (...args: Parameters<typeof poll>) => (await poll(...args)).texts

describe('a DM the owner is answering himself', () => {
  it('a plain question he answered never becomes a card', async () => {
    const hers = [ann(0, 'ты на созвоне?')]
    const owner: Line[] = [
      [-10, 'привет'],
      [21, 'да'],
      [141, 'а зачем тебе?)']
    ]
    for (const now of [1, 30, 160, 11 * MIN, 19 * MIN]) {
      expect(await texts(now, hers, owner)).toEqual([])
    }
  })

  it('a lone smile is no card, answered or not', async () => {
    const smile = [ann(0, ')))', { threadTs: null })]
    const owner: Line[] = [[-7, 'что скажешь?', { root: null }]]
    expect(await texts(1, smile, owner)).toEqual([])
    expect(await texts(30 * MIN, smile, owner)).toEqual([])
  })

  it('an unanswered message gets its card after the wait, and the watch wakes for it', async () => {
    const hers = [ann(0, 'отчёт пустой')]
    const early = await poll(9 * MIN, hers, [[-30, 'привет']])
    expect(early).toMatchObject({ texts: [], wakes: [10 * MIN] })
    expect(await texts(10 * MIN, hers, [[-30, 'привет']])).toEqual(['отчёт пустой'])
  })

  it.each([
    ['посмотри договор', 'ща чекну'],
    ['можешь глянуть договор?', 'да'],
    ['мне надо понять, принял Боб или нет', 'хорошо, разрулю'],
    ['отчёт пустой', 'да, сделаю'],
    ['вот новый макет', 'ок'],
    ['вот новый макет', 'нет'],
    ['вот новый макет', 'https://example.com/task'],
    // A picture alone: what it says is not known.
    ['вот новый макет', ''],
    ['вот новый макет', '\n[file]'],
    ['ты на созвоне?', '\n[file]'],
    ['ты на созвоне?', 'спасибо'],
    ['DEV-42 готова?', 'DEV-43 готова'],
    ['вот новый макет', 'а какой из них?']
  ])('«%s» — «%s» is not the end of it', async (asked, reply) => {
    expect(
      await texts(
        11 * MIN,
        [ann(0, asked)],
        [
          [-30, 'привет'],
          [40, reply]
        ]
      )
    ).toEqual([asked])
  })

  it('a file keeps the card whatever he says', async () => {
    const hers = [ann(0, 'новый макет', { files: ['a.png'] })]
    const owner: Line[] = [
      [-30, 'привет'],
      [40, 'классный макет']
    ]
    expect(await texts(11 * MIN, hers, owner)).toHaveLength(1)
  })

  it('words about a later message do not answer the one before it', async () => {
    const hers = [ann(0, 'отчёт пустой'), ann(200, 'а ты на созвоне?')]
    const owner: Line[] = [
      [-30, 'привет'],
      [220, 'я в офисе']
    ]
    expect(await texts(15 * MIN, hers, owner)).toEqual(['отчёт пустой'])
  })

  it('his «yes» answers the nearest question only', async () => {
    const hers = [ann(0, 'макет у Боба?'), ann(200, 'а ты на созвоне?')]
    const owner: Line[] = [
      [-30, 'привет'],
      [220, 'да']
    ]
    expect(await texts(15 * MIN, hers, owner)).toEqual(['макет у Боба?'])
  })

  it('an agent posting in his name is not him talking, nor him answering', async () => {
    const hers = [ann(0, 'ты на созвоне?')]
    expect(await texts(1, hers, [[-30, 'Выгрузка запущена', { hand: false }]])).toHaveLength(1)
    // The person answers the agent, though the owner writes by hand elsewhere in the DM.
    const elsewhere: Line[] = [
      [-60, 'Выгрузка запущена', { hand: false }],
      [-30, 'привет', { root: null }]
    ]
    expect(await texts(1, hers, elsewhere)).toHaveLength(1)
    const reply: Line[] = [
      [-30, 'привет'],
      [40, 'да', { hand: false }]
    ]
    expect(await texts(11 * MIN, hers, reply)).toHaveLength(1)
  })

  it('talk that ended before, a channel and a group stay as they were', async () => {
    const hers = ann(0, 'ты на созвоне?')
    expect(await texts(1, [hers], [[-11 * MIN, 'привет']])).toHaveLength(1)
    for (const venue of ['channel', 'group'] as const) {
      expect(await texts(1, [{ ...hers, venue }], [[-30, 'привет']])).toHaveLength(1)
    }
  })

  it('an answer to a waiting is left to the reply forward: no card at any time', async () => {
    const hers = ann(0, 'всё верно, выгрузка полная')
    const answers = (): HqIntakeAnswer[] => [
      { channel: 'D0ANN01', authorSlackId: 'UANN', at: hers.at, ts: hers.ts, threadTs: ROOT }
    ]
    for (const now of [1, 11 * MIN]) {
      expect(await poll(now, [hers], [[-30, 'привет']], { answers })).toMatchObject({
        manual: [],
        texts: [],
        wakes: []
      })
    }
  })

  it('a card already up is not taken back', async () => {
    const shown = ann(0, 'ты на созвоне?')
    const raised = () => new Map([[hqIntakeKey(shown), JSON.stringify(shown)]])
    const owner: Line[] = [
      [-30, 'привет'],
      [20, 'да']
    ]
    expect(await texts(11 * MIN, [shown], owner, { raised })).toHaveLength(1)
  })
})

describe('a card he answered by hand is a quiet line', () => {
  const hi: Line = [-30, 'привет']
  const answer: Line = [40, 'да, сделаю']

  it('stays quiet while nothing new comes, also when his words left the search', async () => {
    const hers = [ann(0, 'отчёт пустой')]
    const first = await poll(11 * MIN, hers, [hi, answer])
    expect(first.quiet).toEqual(['отчёт пустой'])
    expect((await poll(12 * MIN, hers, [], first)).quiet).toEqual(['отчёт пустой'])
    expect((await poll(13 * MIN, [], [], first)).quiet).toEqual(['отчёт пустой'])
  })

  it('a file he answered is quiet too', async () => {
    const hers = [ann(0, 'новый макет', { files: ['a.png'] })]
    expect((await poll(11 * MIN, hers, [hi, answer])).quiet).toEqual(['новый макет'])
  })

  it('no answer seen: read late, or back from a wait the search lost', async () => {
    const late = [ann(0, 'отчёт пустой', { ownerSpoke: true })]
    expect(await poll(11 * MIN, late, [])).toMatchObject({ manual: [true], quiet: [] })
    const store = { ownerTalk: hqDmTalkFiles(dir), slackAccount: () => 'ann' }
    await poll(MIN, [ann(0, 'отчёт пустой')], [hi], store)
    expect(await poll(300 * MIN, [], [], store)).toMatchObject({ manual: [true], quiet: [] })
  })

  const THANKS = ['Thanks', 'thanks a lot!', 'Спасибо большое', 'спасибо <@U0BOB>']

  it('his words under it are no answer: a question back, another task, a picture, thanks', async () => {
    const hers = [ann(0, 'отчёт пустой по DEV-100, посмотри')]
    for (const text of [
      'ты на созвон идёшь?',
      'DEV-200 уже выкатили',
      '[file]',
      ':eyes:',
      ...THANKS
    ]) {
      const got = await poll(11 * MIN, hers, [hi, [40, text]])
      expect(got).toMatchObject({ manual: [true], quiet: [] })
    }
    const promised = await poll(11 * MIN, hers, [hi, [40, 'Спасибо, сделаю']])
    expect(promised.quiet).toHaveLength(1)
    // A question beside the answer takes nothing back.
    const both = await poll(11 * MIN, hers, [hi, answer, [50, 'ты на созвон идёшь?']])
    expect(both.quiet).toHaveLength(1)
  })

  it('a voice message nobody heard beside it keeps the card whole', async () => {
    // What the search leaves on a line with an unheard voice next to it.
    const beside = [ann(0, 'отчёт пустой', { ownerSpoke: true })]
    expect((await poll(11 * MIN, beside, [hi, answer])).quiet).toEqual([])
    const inside = [ann(0, 'отчёт пустой'), ann(20, '', { files: ['voice.m4a'] })]
    expect((await poll(11 * MIN, inside, [hi, answer])).quiet).toEqual([])
  })

  it('only the message he answered is quiet, not the next one', async () => {
    const hers = [ann(0, 'отчёт пустой'), ann(60, 'посмотри договор')]
    const got = await poll(15 * MIN, hers, [hi, [30, 'да, сделаю']])
    expect(got.texts).toEqual(['отчёт пустой', 'посмотри договор'])
    expect(got.quiet).toEqual(['отчёт пустой'])
  })

  it('a new line or an edit in the card makes it whole again', async () => {
    const hers = [ann(0, 'отчёт пустой')]
    const first = await poll(11 * MIN, hers, [hi, answer])
    const joined = await poll(12 * MIN, [...hers, ann(100, 'и договор тоже')], [], first)
    expect(joined).toMatchObject({
      texts: ['отчёт пустой\nи договор тоже'],
      quiet: [],
      raises: ['и договор тоже']
    })
    const edited = await poll(12 * MIN, [ann(0, 'отчёт пустой, посмотри')], [], first)
    expect(edited).toMatchObject({
      texts: ['отчёт пустой, посмотри'],
      quiet: [],
      raises: ['отчёт пустой, посмотри']
    })
    expect((await poll(12 * MIN, hers, [], first)).raises).toEqual([])
  })

  it.each([
    ['a changed link', 'вот отчёт', { links: ['https://a.example/2'] }, 'https://a.example/2'],
    ['a changed file', 'вот отчёт', { files: ['b.pdf'] }, 'b.pdf'],
    ['a removed file', 'вот отчёт', { files: [] }, 'Removed: a.pdf'],
    ['a removed link', 'вот отчёт', { links: [] }, 'Removed: https://a.example/1'],
    ['words and a link', 'вот новый отчёт', { links: ['https://a.example/2'] }, 'вот новый отчёт']
  ])('%s after his answer raises the card again', async (_what, text, over, raise) => {
    const was = { links: ['https://a.example/1'], files: ['a.pdf'] }
    const first = await poll(11 * MIN, [ann(0, 'вот отчёт', was)], [hi, answer])
    expect(first.quiet).toEqual(['вот отчёт'])
    const now = [ann(0, text, { ...was, ...over })]
    expect(await poll(12 * MIN, now, [], first)).toMatchObject({ quiet: [], raises: [raise] })
  })

  it('a new file without words after his answer raises the card again', async () => {
    const hers = [ann(0, 'отчёт пустой')]
    const first = await poll(11 * MIN, hers, [hi, answer])
    const joined = [...hers, ann(100, '', { files: ['b.pdf'] })]
    expect(await poll(12 * MIN, joined, [], first)).toMatchObject({ quiet: [], raises: ['b.pdf'] })
  })

  describe('the request was edited while it waited for its card', () => {
    const open = () => ({ ownerTalk: hqDmTalkFiles(dir), slackAccount: () => 'ann' })
    const was = ann(0, 'отчёт пустой', { links: ['https://a.example/1'], files: ['a.pdf'] })

    it.each([
      ['words', { text: 'отчёт пустой, посмотри договор' }],
      ['a link', { links: ['https://a.example/2'] }],
      ['a file', { files: ['b.pdf'] }]
    ])('%s after his answer: the card is whole, also over a restart', async (_what, over) => {
      const now = [{ ...was, ...over }]
      await poll(MIN, [was], [hi, answer], open())
      await poll(2 * MIN, now, [hi, answer], open())
      expect(await poll(11 * MIN, now, [hi, answer], open())).toMatchObject({
        texts: [now[0].text],
        manual: [true],
        quiet: []
      })
    })

    it('seen only when the card is due', async () => {
      await poll(9 * MIN, [was], [hi, answer], open())
      const now = [{ ...was, text: 'посмотри договор' }]
      expect((await poll(11 * MIN, now, [hi, answer], open())).quiet).toEqual([])
    })

    it('a plain question he answered, edited into another, is not dropped', async () => {
      await poll(MIN, [ann(0, 'ты на созвоне?')], [hi, [40, 'да']], open())
      const now = [ann(0, 'договор у Боба?')]
      expect(await texts(11 * MIN, now, [hi, [40, 'да']], open())).toEqual(['договор у Боба?'])
    })

    it('before his answer: he answered the new words', async () => {
      const now = [{ ...was, text: 'отчёт пустой, посмотри' }]
      await poll(20 / 60, [was], [hi], open())
      await poll(MIN, now, [hi], open())
      const got = await poll(11 * MIN, now, [hi, [2 * MIN, 'да, сделаю']], open())
      expect(got.quiet).toEqual(['отчёт пустой, посмотри'])
      expect(JSON.stringify([...got.raised().values()])).not.toContain('dmEditedAt')
    })
  })

  it('a card a chat has, or gave back, is not a quiet line', async () => {
    const { raised } = await poll(11 * MIN, [ann(0, 'отчёт пустой')], [hi, answer])
    const card = readHqIntake([...raised().values()][0])!
    expect(hqAnsweredByHand(card)).toBe(true)
    const chat = { chat: 'c1', title: 'Reports', at: 1 }
    for (const over of [
      { sent: chat },
      { taken: { chat: 'c1' } },
      { deliveryPending: true },
      { waitingReview: [] },
      { aiVia: 'reply' },
      { notMine: [chat] },
      { venue: 'channel' },
      { more: ['another line'] }
    ]) {
      expect(hqAnsweredByHand({ ...card, ...over } as HqIntake)).toBe(false)
    }
  })
})

describe('the wait across a restart', () => {
  const open = (account = 'ann') => ({ ownerTalk: hqDmTalkFiles(dir), slackAccount: () => account })
  const hers = [ann(0, 'отчёт пустой')]

  it('a message the search no longer reaches still gets its card, once it is due', async () => {
    expect(await texts(MIN, hers, [[-30, 'привет']], open())).toEqual([])
    expect(await texts(2 * MIN, [], [], open())).toEqual([])
    // Orca+ was closed for five hours; the first full pass brings it back, a quick one does not.
    expect(await texts(300 * MIN, [], [], { ...open(), quick: true })).toEqual([])
    expect(await texts(300 * MIN, [], [], open())).toEqual(['отчёт пустой'])
    // Until the card is up the message stays saved; then it is let go. He may have answered: his card only.
    expect(await poll(301 * MIN, [], [], open())).toMatchObject({
      texts: ['отчёт пустой'],
      manual: [true]
    })
    const raised = () => new Map([[hqIntakeKey(hers[0]), JSON.stringify(hers[0])]])
    await poll(302 * MIN, [], [], { ...open(), raised })
    expect(open().ownerTalk('ann').read().held).toEqual([])
  })

  it('a failed search leaves the wait alone', async () => {
    await poll(MIN, hers, [[-30, 'привет']], open())
    const read: HqSlackIntakeDeps['read'] = async (run) =>
      run({
        marked: async () => ({ drafts: [], complete: true }),
        mentioned: async () => {
          throw new Error('offline')
        }
      })
    expect(await texts(30 * MIN, [], [], { ...open(), read })).toEqual([])
    expect(open().ownerTalk('ann').read().held).toHaveLength(1)
  })

  it('an answered message stays closed when his lines have left the transcript', async () => {
    const chat = [ann(0, 'ты на созвоне?')]
    const owner: Line[] = [
      [-30, 'привет'],
      [20, 'да']
    ]
    expect(await texts(11 * MIN, chat, owner, open())).toEqual([])
    expect(await texts(60 * MIN, chat, [], open())).toEqual([])
    // An edit after his answer is news.
    const edited = [ann(0, 'ты на созвоне? посмотри договор')]
    expect(await texts(61 * MIN, edited, [], open())).toHaveLength(1)
  })

  it('an account changed in the middle of a poll gets no card and no saved message', async () => {
    let account = 'ann'
    const items: unknown[] = []
    const ownerTalk = hqDmTalkFiles(dir)
    const midway = (now: number) =>
      poll(now, [], [], {
        ownerTalk,
        slackAccount: () => account,
        sync: (_kind, synced) => void items.push(...synced),
        read: async (run) =>
          run({
            marked: async () => ({ drafts: [], complete: true }),
            mentioned: async () => {
              account = 'bob'
              return [{ ...hers[0], talk: [his([-30, 'привет'])] }]
            }
          })
      })
    // Once while the message would wait, once when its card would be due.
    for (const now of [MIN, 11 * MIN]) {
      account = 'ann'
      await midway(now)
    }
    expect(items).toEqual([])
    expect(readdirSync(dir)).toEqual([])
  })

  it('another Slack account sees none of it', async () => {
    await poll(MIN, hers, [[-30, 'привет']], open())
    expect(await texts(300 * MIN, [], [], open('bob'))).toEqual([])
    expect(await texts(300 * MIN, [], [], open())).toHaveLength(1)
  })
})
