import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { readSource } from '../../read-orca/pulse-source'
import { OgeStore } from '../../store/oge-store'
import { INBOX_CARDS } from './inbox-cards'
import { talksPart } from './part'
import { readTalk, talkOfMessage } from './talk-store'

const T0 = 1_800_000_000
const DM = 'D0ACME'

test('cards of the live base come apart into messages, once, and a closed card opens again', async () => {
  const store = new OgeStore(':memory:', [talksPart])
  const card = (id: string) => readTalk(store.as('test'), id)!
  const pulse = new DatabaseSync(':memory:')
  pulse.exec(`CREATE TABLE inbox (id TEXT PRIMARY KEY, kind TEXT, ref_id TEXT, dedupe_key TEXT,
    created_at INTEGER, done_at INTEGER)`)
  const insert = pulse.prepare('INSERT INTO inbox VALUES (?, ?, ?, ?, ?, ?)')
  const at = T0 * 1000
  const ts = (second: number) => `${T0 + second}.000100`
  const link = `https://acme.slack.com/archives/${DM}/p${T0 + 60}000100?thread_ts=${ts(0)}&cid=${DM}`
  const intake = (parts: string[], extra: object = {}) =>
    JSON.stringify({
      channel: DM,
      ts: ts(0),
      threadTs: null,
      author: 'Ann',
      authorSlackId: 'UANN',
      at,
      text: parts.join('\n'),
      dmParts: parts.map((part, i) => ({ ts: ts(i), at: at + i * 1000, length: part.length })),
      ...extra
    })
  const talks = async (now: number) => {
    await readSource(pulse, store, INBOX_CARDS, { now: () => now })
    return store.as('test').all('SELECT DISTINCT talk_id FROM talks_line')
  }
  const events = () => Number(store.as('test').all('SELECT MAX(seq) AS n FROM event')[0]?.n)

  insert.run('a', 'hq-intake', intake(['Hi', 'two\nlines', 'send it']), 'k', at, at + 5000)
  insert.run('b', 'hq-intake', '{broken', 'broken', at, null)
  insert.run('c', 'hq-intake', intake(['x'], { channel: 'gitlab' }), 'gitlab', at, null)
  expect(await talks(at + 10_000)).toHaveLength(1)
  const id = `talk:${DM}:${ts(0)}`
  expect(card(id).items.map((item) => item.text)).toEqual(['Hi', 'two\nlines', 'send it'])
  expect(card(id).unread).toBe(false)
  expect(
    store.as('test').all("SELECT entity_id FROM event WHERE kind = 'talk.unreadable'")
  ).toEqual([{ entity_id: 'b' }])

  // The same card raised again is a second row; the answer to our question is another kind of row.
  insert.run('d', 'hq-intake', intake(['Hi', 'two\nlines', 'send it']), 'k', at + 20_000, null)
  const reply = { author: 'Ann', reply: 'Ann: option 2\nAnn: not 3', replyLink: link }
  insert.run('e', 'hq-waiting-reply', JSON.stringify(reply), 'w', at + 60_000, null)
  expect(await talks(at + 70_000)).toHaveLength(1)
  expect(card(id).unread).toBe(true)
  expect(card(id).items.at(-1)?.text).toBe('option 2\nnot 3')
  expect(talkOfMessage(store.as('test'), `slack:${DM}:${ts(0)}#${ts(60)}`)?.id).toBe(id)

  // A full look again an hour later finds nothing new.
  const settled = events()
  await talks(at + 3_600_000)
  expect(events()).toBe(settled)
  pulse.close()
  store.close()
})
