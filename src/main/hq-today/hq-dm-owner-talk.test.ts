import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HqDmTalkLine } from '../../shared/hq-dm-burst'
import { hqIntakeKey, type HqIntake } from '../../shared/hq-slack-intake'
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
    manual: cards.map((card) => !!card.ownerSpoke)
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
    // A deed asked for as a question: «yes» is a promise, not the deed.
    ['Отправишь счёт сегодня?', 'да'],
    ['Счёт сегодня отправим?', 'да'],
    ['Will you send the invoice today?', 'Yes'],
    ['Are you going to pay it?', 'yes'],
    // A promise to find out is not the answer.
    ['Где договор?', 'спрошу у Боба'],
    ['Когда релиз?', 'завтра скажу'],
    ['Когда релиз?', 'разберусь'],
    ['Where is the contract?', 'I’ll check with Bob'],
    ['Where is the contract?', 'Let me ask Bob'],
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

  it.each([
    ['когда релиз?', 'в четверг'],
    ['где договор?', 'у Боба'],
    ['Is staging ready?', 'Yes']
  ])('«%s» — «%s» settles it', async (asked, reply) => {
    const owner: Line[] = [
      [-30, 'привет'],
      [40, reply]
    ]
    expect(await texts(11 * MIN, [ann(0, asked)], owner)).toEqual([])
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
      expect(await poll(now, [hers], [[-30, 'привет']], { answers })).toEqual({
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

  it('a question edited after his answer gets a card, though his lines are still there', async () => {
    const owner: Line[] = [
      [-30, 'привет'],
      [20, 'да']
    ]
    const before = [ann(0, 'staging готов?')]
    const after = [ann(0, 'production готов?')]
    // Edited while the answer still waits, with a poll in between; then after it was closed.
    await poll(MIN, before, owner, open())
    await poll(2 * MIN, after, owner, open())
    expect(await texts(11 * MIN, after, owner, open())).toEqual(['production готов?'])
    rmSync(dir, { recursive: true, force: true })
    dir = mkdtempSync(join(tmpdir(), 'hq-owner-talk-'))
    expect(await texts(11 * MIN, before, owner, open())).toEqual([])
    expect(await texts(12 * MIN, after, owner, open())).toEqual(['production готов?'])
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
