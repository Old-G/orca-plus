import { afterEach, beforeEach, expect, test } from 'vitest'
import { OgeStore } from '../../store/oge-store'
import { talksPart } from './part'
import { addLine, readTalk, talkOfMessage, type TalkCard } from './talk-store'

const T0 = 1_800_000_000
const DM = 'D0ACME'

let store: OgeStore
beforeEach(() => {
  store = new OgeStore(':memory:', [talksPart])
})
afterEach(() => store.close())

type Said = { channel?: string; root?: number; author?: string; done?: boolean }

/** Ann writes `text` `second` seconds in; returns the card it landed on. */
function say(second: number, text: string, said: Said = {}): string {
  return store.transaction('test', (tx) =>
    addLine(tx, {
      channel: said.channel ?? DM,
      ts: `${T0 + second}.000100`,
      root: said.root === undefined ? null : `${T0 + said.root}.000100`,
      at: (T0 + second) * 1000,
      text,
      attached: 0,
      summary: null,
      answer: false,
      author: said.author ?? 'UANN',
      authorId: said.author ?? 'UANN',
      card: `card-${second}`,
      authorName: 'Ann',
      url: null,
      cardAt: (T0 + second) * 1000,
      doneAt: said.done ? (T0 + second) * 1000 : null
    })
  )
}
const card = (id: string): TalkCard => readTalk(store.as('test'), id)!

test('ten chat lines with no shared words are one card', () => {
  const lines = [
    'the bot reads the ticket',
    'and everyone has access',
    'purple tomorrow',
    'who tags us there?',
    'send me the guide',
    'instead of a comma',
    'I found a way around',
    'every day something new',
    'check the second page',
    'or where'
  ]
  const ids = lines.map((text, i) => say(i * 200, text))
  expect(new Set(ids).size).toBe(1)
  expect(card(ids[0]!).items.map((item) => item.text)).toEqual(lines)
  // Eleven minutes of silence end the talk.
  expect(say(9 * 200 + 660, 'one more thing')).not.toBe(ids[0])
})

test('a line naming another task starts its own card', () => {
  const first = say(0, 'DEV-101 is stuck')
  expect(say(30, 'it waits for the key')).toBe(first)
  const second = say(60, 'DEV-202 needs a review')
  expect(second).not.toBe(first)
  expect(say(90, 'the second page of it')).toBe(second)
  expect(say(120, 'DEV-101 works now')).toBe(first)
  const third = say(150, 'Another question: who has the keys')
  expect([first, second]).not.toContain(third)
  expect(say(160, 'look at MR !7')).toBe(third)
  expect(say(170, 'and at MR !8')).not.toBe(third)
})

test('two threads of one DM stay two cards', () => {
  const one = say(0, 'the refund list', { root: -5000 })
  const two = say(120, 'the welcome letter', { root: -9000 })
  expect(two).not.toBe(one)
  expect(say(130, 'page two', { root: -5000 })).toBe(one)
  // Within a minute it is one breath, whatever thread it fell into; the thread itself is kept half an hour.
  expect(say(150, 'and page three', { root: -7000 })).toBe(one)
  expect(say(120 + 29 * 60, 'signed', { root: -9000 })).toBe(two)
  expect(say(120 + 60 * 60, 'sent', { root: -9000 })).not.toBe(two)
  // A thread opened under a line of the talk is the same talk, and so is what follows in it.
  const top = say(9000, 'the bot is silent')
  expect(say(9020, 'since noon', { root: 9000 })).toBe(top)
  expect(say(9040, 'and here too', { root: 9000 })).toBe(top)
  // In a channel each top-level message is a thread of its own, and authors never share a card.
  const post = say(0, 'the plan', { channel: 'C0ACME' })
  expect(say(10, 'the budget', { channel: 'C0ACME' })).not.toBe(post)
  expect(say(20, 'agreed', { channel: 'C0ACME', root: 0, author: 'UBOB' })).not.toBe(post)
  expect(say(30, 'page three', { channel: 'C0ACME', root: 0 })).toBe(post)
})

test('a request inside a series is never lost', () => {
  const id = say(0, 'we are on the call', { done: true })
  say(20, 'purple tomorrow', { done: true })
  expect(card(id).unread).toBe(false)
  // The owner is done with the card; the ask that comes next makes it unread and is an item of its own.
  expect(say(40, 'where do I put the new notes?')).toBe(id)
  expect(card(id)).toMatchObject({ unread: true, shown: true })
  expect(card(id).items.at(-1)).toMatchObject({ kind: 'ask', doneAt: null })
  // Thanks after it asks for nothing and takes nothing away.
  say(50, 'thanks!')
  expect(card(id).items.at(-1)?.kind).toBe('quiet')
  expect(card(id).unread).toBe(true)
  // A late line of the same minutes finds its place by the time it was written.
  expect(say(30, 'can you share the guide')).toBe(id)
  expect(card(id).items.map((item) => item.kind)).toEqual(['said', 'said', 'ask', 'ask', 'quiet'])
})

test('a request under another heading is never hidden', () => {
  const plan = say(0, 'the refund letter for Acme is ready')
  expect(say(40, 'the second paragraph is new')).toBe(plan)
  // Another matter with no «separately» and no other task: the ask and what follows it leave the old card.
  const board = say(200, 'сделай на дашборде фильтр по складам')
  expect(board).not.toBe(plan)
  expect(say(230, 'и чтобы цвета были')).toBe(board)
  expect(say(400, 'the refund letter goes to Acme tomorrow')).toBe(plan)
  // A remark with a subject of its own is one too; an ask that says «by the way» needs no pause.
  const news = say(700, 'вчера приехали коробки возле склада, половина мокрая, водитель уехал')
  expect([plan, board]).not.toContain(news)
  expect(say(710, 'а кстати что с Анной')).not.toBe(news)
  // Deep in a thread an ask with nothing in common is on its own; one that answers first is not.
  const thread = say(20_000, 'the welcome letter', { root: 15_000 })
  expect(say(20_600, 'who signs?', { root: 15_000 })).toBe(thread)
  expect(say(21_600, 'great, when do we start?', { root: 15_000 })).toBe(thread)
  expect(say(22_700, 'are you at lunch?', { root: 15_000 })).not.toBe(thread)
  // «Hi» has no subject: the ask after it is the same card.
  const hi = say(40_000, 'привет')
  expect(say(40_120, 'check the warehouse report please')).toBe(hi)
})

test('a link in one thread of a card says nothing about a request in another', () => {
  const id = say(0, 'here it is https://acme.example/work', { root: -5000 })
  expect(say(20, 'and what about lunch?', { root: -9000 })).toBe(id)
  expect(say(30, 'or tea', { root: -9000 })).toBe(id)
  const near = (second: number, root: number) =>
    talkOfMessage(
      store.as('test'),
      `slack:${DM}:${T0 + root}.000100#${T0 + second}.000100`
    )?.items.map((item) => item.text)
  expect(near(20, -9000)).toEqual(['and what about lunch?', 'or tea'])
  expect(near(0, -5000)).toEqual(['here it is https://acme.example/work'])
  // Two roots at the top of the DM do not tie their threads together.
  const top = say(9000, 'the bot is silent')
  expect(say(9010, 'and the lamp')).toBe(top)
  expect(say(9020, 'see https://acme.example/bot', { root: 9000 })).toBe(top)
  expect(say(9030, 'who has a spare one?', { root: 9010 })).toBe(top)
  expect(near(9030, 9010)).toEqual(['and the lamp', 'who has a spare one?'])
})

test('a request inside a talk is taken for one in the words people use', () => {
  const kind = (second: number, text: string) => {
    const id = say(second, text)
    return card(id).items.find((item) => item.text === text)?.kind
  }
  const asked = [
    'по этому таск на Анну',
    'давай ещё пингуй его',
    'получается сейчас будет тихий режим',
    'файл не открывается',
    'хорошо было бы каждый день'
  ]
  asked.forEach((text, i) => expect([text, kind(i * 5000, text)]).toEqual([text, 'ask']))
  const plain = ['давай))', 'получается так', 'завтра фиолетовая', 'вытаскивали весь день']
  plain.forEach((text, i) => expect([text, kind(100_000 + i * 5000, text)]).toEqual([text, 'said']))
})

test('only courtesy is noise; a yes is shown unless our last line closed the talk', () => {
  expect(card(say(0, 'thank you!')).shown).toBe(false)
  expect(card(say(5000, 'yes')).shown).toBe(true)
  const ours = (second: number, body: string) =>
    store.as('test').put('message', `slack:${DM}:${T0 + second}.1#${T0 + second}.1`, {
      direction: 'out',
      conversation_key: `slack:${DM}:${T0 + second}.1`,
      thread_ref: `${T0 + second}.1`,
      external_id: `${T0 + second}.1`,
      body,
      at: (T0 + second) * 1000
    })
  ours(9000, 'Done')
  expect(card(say(9010, 'ok')).shown).toBe(false)
  ours(19000, 'Shall I merge it?')
  expect(card(say(19010, 'yes')).shown).toBe(true)
})

test('a voice line heard later speaks up, and an older card never overrules a newer one', () => {
  const tx = store.as('test')
  const line = {
    channel: DM,
    ts: `${T0}.000100`,
    root: null,
    at: T0 * 1000,
    text: '',
    attached: 1,
    summary: null,
    answer: false,
    author: 'UANN',
    authorId: 'UANN',
    card: 'a',
    authorName: 'Ann',
    url: null,
    cardAt: 10,
    doneAt: null
  }
  const id = addLine(tx, line)
  expect(card(id)).toMatchObject({ shown: true, unread: true })
  addLine(tx, { ...line, text: 'can you send the guide', cardAt: 20, doneAt: 30 })
  expect(card(id).items).toMatchObject([
    { text: 'can you send the guide', kind: 'ask', doneAt: 30 }
  ])
  expect(tx.get('message', card(id).items[0]!.messageId)?.body).toBe('can you send the guide')
  const events = tx.eventsAfter(0, 100).length
  addLine(tx, line)
  expect(card(id).unread).toBe(false)
  expect(tx.eventsAfter(0, 100)).toHaveLength(events)
})
