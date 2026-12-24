import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { readSource } from '../../read-orca/pulse-source'
import { OgeStore } from '../../store/oge-store'
import { INBOX_CARDS, WAITING_ASKS } from './inbox-cards'
import { talksPart } from './part'
import { readTalk, talkOfMessage } from './talk-store'

const T0 = 1_800_000_000
const DM = 'D0ACME0001'
const at = T0 * 1000
const ts = (second: number) => `${T0 + second}.000100`
const link = `https://acme.slack.com/archives/${DM}/p${T0 + 60}000100?thread_ts=${ts(0)}&cid=${DM}`

function openBases() {
  const store = new OgeStore(':memory:', [talksPart])
  const pulse = new DatabaseSync(':memory:')
  pulse.exec(`CREATE TABLE inbox (id TEXT PRIMARY KEY, kind TEXT, ref_id TEXT, dedupe_key TEXT,
    created_at INTEGER, done_at INTEGER);
    CREATE TABLE waitings (id TEXT PRIMARY KEY, direction TEXT, status TEXT, source_ref TEXT,
    sent_ts TEXT, created_at INTEGER, resolved_at INTEGER)`)
  return { store, pulse, insert: pulse.prepare('INSERT INTO inbox VALUES (?, ?, ?, ?, ?, ?)') }
}

test('cards of the live base come apart into messages, once, and a closed card opens again', async () => {
  const { store, pulse, insert } = openBases()
  const card = (id: string) => readTalk(store.as('test'), id)!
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
  const reply = {
    author: 'Ann',
    reply: 'Ann: option 2\nAnn: not 3',
    replyTs: ts(60),
    replyLink: link
  }
  insert.run('e', 'hq-waiting-reply', JSON.stringify(reply), 'w', at + 60_000, null)
  expect(await talks(at + 70_000)).toHaveLength(1)
  expect(card(id).unread).toBe(true)
  expect(card(id).items.at(-1)?.text).toBe('option 2\nnot 3')
  expect(talkOfMessage(store.as('test'), `slack:${DM}#wait:e`)?.id).toBe(id)

  // A full look again an hour later finds nothing new.
  const settled = events()
  await talks(at + 3_600_000)
  expect(events()).toBe(settled)
  pulse.close()
  store.close()
})

test('a card that sums up several messages never speaks for one of them', async () => {
  const { store, pulse, insert } = openBases()
  const tx = store.as('test')
  const base = { channel: 'C0ACME0001', ts: ts(0), threadTs: ts(0), at, author: 'Bob' }
  const plain = { ...base, authorSlackId: 'UANN', author: 'Ann', text: 'send the plan' }
  insert.run('a', 'hq-intake', JSON.stringify(plain), 'a', at, null)
  const whole = { ...base, authorSlackId: 'UBOB', conversationId: 'c1', text: 'Ann: plan\nBob: ok' }
  insert.run('b', 'hq-intake', JSON.stringify(whole), 'b', at + 1000, null)
  const burst = { ...base, ts: ts(5), text: 'one\ntwo', authorSlackId: 'UANN', more: [ts(9)] }
  insert.run('c', 'hq-intake', JSON.stringify(burst), 'c', at + 2000, null)
  await readSource(pulse, store, INBOX_CARDS)
  expect(tx.get('message', `slack:C0ACME0001:${ts(0)}#${ts(0)}`)).toMatchObject({
    body: 'send the plan',
    author_ref: 'UANN'
  })
  expect(tx.get('message', `slack:C0ACME0001#card:${ts(0)}`)).toMatchObject({
    external_id: null,
    author_ref: null
  })
  expect(tx.get('message', `slack:C0ACME0001#card:${ts(5)}`)).toMatchObject({ external_id: null })
  pulse.close()
  store.close()
})

test('an answer we wait for is shown without a link, as courtesy, and grown in place', async () => {
  const { store, pulse, insert } = openBases()
  const tx = store.as('test')
  const look = (now: number) => readSource(pulse, store, INBOX_CARDS, { now: () => now })
  const answer = (second: number, reply: string, extra: object = {}) =>
    JSON.stringify({ waitingId: 'w', author: 'Ann', reply, replyTs: ts(second), link, ...extra })
  insert.run('a', 'hq-waiting-reply', answer(60, 'Ann: thanks'), 'w:60', at + 60_000, null)
  insert.run('b', 'hq-waiting-reply', answer(70, 'secret', { link: null }), 'x', at, null)
  await look(at + 61_000)
  const first = talkOfMessage(tx, `slack:${DM}#wait:a`)!
  expect(first).toMatchObject({ shown: true, unread: true })
  // Its place is unknown, so it may be a letter: shown, but its words are not copied.
  expect(talkOfMessage(tx, 'slack:wait-w#wait:b')).toMatchObject({
    unread: true,
    items: [{ text: '' }]
  })
  pulse
    .prepare('UPDATE inbox SET ref_id = ?, dedupe_key = ?, created_at = ? WHERE id = ?')
    .run(answer(90, 'Ann: thanks\nAnn: take the second'), 'w:90', at + 90_000, 'a')
  await look(at + 91_000)
  expect(readTalk(tx, first.id)!.items).toMatchObject([{ text: 'thanks\ntake the second' }])
  pulse.exec(`UPDATE inbox SET done_at = ${at + 95_000} WHERE id = 'a'`)
  await look(at + 96_000)
  expect(readTalk(tx, first.id)!.unread).toBe(false)
  pulse.close()
  store.close()
})

test('a closed card closes a message it no longer names; a later card keeps its own', async () => {
  const { store, pulse, insert } = openBases()
  const tx = store.as('test')
  const said = (second: number) =>
    JSON.stringify({ channel: DM, ts: ts(second), at: at + second * 1000, text: `n${second}` })
  insert.run('a', 'hq-intake', said(0), 'a', at, null)
  insert.run('b', 'hq-intake', said(5), 'b', at + 5000, null)
  await readSource(pulse, store, INBOX_CARDS, { now: () => at + 6000 })
  // Row «a» now speaks of another message, and row «b» still holds its own.
  pulse
    .prepare("UPDATE inbox SET ref_id = ?, created_at = ? WHERE id = 'a'")
    .run(said(9), at + 9000)
  await readSource(pulse, store, INBOX_CARDS, { now: () => at + 10_000 })
  pulse.exec(`UPDATE inbox SET done_at = ${at + 12_000} WHERE id = 'a'`)
  await readSource(pulse, store, INBOX_CARDS, { now: () => at + 13_000 })
  expect(
    tx.all('SELECT text FROM talks_line WHERE done_at IS NULL').map((row) => row.text)
  ).toEqual(['n5'])
  pulse.close()
  store.close()
})

test('an ok to a line an open waiting asked with is an answer', async () => {
  const { store, pulse, insert } = openBases()
  const ours = `slack:${DM}:${ts(0)}`
  store.as('test').put('message', `${ours}#${ts(0)}`, {
    direction: 'out',
    conversation_key: ours,
    thread_ref: ts(0),
    external_id: ts(0),
    body: 'The export is ready.',
    at
  })
  pulse
    .prepare('INSERT INTO waitings VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('w', 'on-them', 'open', `slack:${DM}:${ts(0)}`, null, at, at + 20_000)
  const ok = (second: number) =>
    JSON.stringify({ channel: DM, ts: ts(second), at: at + second * 1000, text: 'ok' })
  insert.run('a', 'hq-intake', ok(10), 'a', at + 10_000, null)
  insert.run('b', 'hq-intake', ok(30), 'b', at + 30_000, null)
  await readSource(pulse, store, WAITING_ASKS)
  await readSource(pulse, store, INBOX_CARDS)
  expect(
    store
      .as('test')
      .all('SELECT kind FROM talks_line ORDER BY at')
      .map((row) => row.kind)
  ).toEqual(['said', 'quiet'])
  pulse.close()
  store.close()
})
