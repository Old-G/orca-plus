import { afterEach, beforeEach, expect, test } from 'vitest'
import { OgeStore } from '../../store/oge-store'
import { talksPart } from './part'
import { addLine, readTalk, type TalkCard } from './talk-store'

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
  const two = say(20, 'the welcome letter', { root: -9000 })
  expect(two).not.toBe(one)
  expect(say(40, 'page two', { root: -5000 })).toBe(one)
  // A thread opened under a line of the talk is the same talk, and so is what follows in it.
  const top = say(60, 'the bot is silent')
  expect(say(80, 'since noon', { root: 60 })).toBe(top)
  expect(say(100, 'and here too', { root: 60 })).toBe(top)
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
