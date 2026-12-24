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
    sent_ts TEXT, created_at INTEGER, resolved_at INTEGER, reply_ts TEXT, reply_author_id TEXT)`)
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
  expect(await talks(at + 10_000)).toHaveLength(2)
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
  expect(await talks(at + 70_000)).toHaveLength(2)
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
    .prepare('INSERT INTO waitings VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)')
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

test('an answer keeps its words by the question link or a Slack author, and names its newest one', async () => {
  const { store, pulse, insert } = openBases()
  const tx = store.as('test')
  const look = (now: number) => readSource(pulse, store, INBOX_CARDS, { now: () => now })
  const answer = (waitingId: string, extra: object) =>
    JSON.stringify({
      waitingId,
      author: 'Ann',
      reply: 'Ann: ok',
      replyTs: ts(60),
      link: null,
      ...extra
    })
  const wait = pulse.prepare(
    "INSERT INTO waitings VALUES (?, 'on-them', 'open', NULL, NULL, 0, NULL, ?, ?)"
  )
  wait.run('dm', ts(60), 'UANN0001')
  wait.run('mail', ts(60), 'ann@example.com')
  insert.run('a', 'hq-waiting-reply', answer('q', { questionLink: link }), 'a', at, null)
  insert.run('b', 'hq-waiting-reply', answer('dm', {}), 'b', at, null)
  insert.run('c', 'hq-waiting-reply', answer('mail', {}), 'c', at, null)
  // The same answer passed to a chat: all its words under its newest message.
  const passed = { channel: DM, ts: ts(60), at, text: 'one\ntwo', author: 'Ann', aiVia: 'answer' }
  insert.run('d', 'hq-intake', JSON.stringify(passed), 'd', at, null)
  await look(at + 1000)
  expect(tx.get('message', `slack:${DM}#wait:a`)).toMatchObject({ body: 'ok', url: link })
  expect(tx.get('message', 'slack:wait-dm#wait:b')).toMatchObject({
    body: 'ok',
    author_ref: 'UANN0001'
  })
  expect(tx.get('message', 'slack:wait-mail#wait:c')).toMatchObject({ body: '', author_ref: null })
  expect(tx.get('message', `slack:${DM}#card:${ts(60)}`)).toMatchObject({ external_id: null })

  // Bob's correction takes the place of Ann's reaction, even in the same words.
  wait.run('q', ts(90), 'UBOB0001')
  const next = link.replace(String(T0 + 60), String(T0 + 90))
  const bob = { author: 'Bob', reply: 'Bob: ok', replyTs: ts(90), replyLink: next }
  pulse
    .prepare("UPDATE inbox SET ref_id = ?, created_at = ? WHERE id = 'a'")
    .run(answer('q', bob), at + 5000)
  await look(at + 6000)
  expect(tx.get('message', `slack:${DM}#wait:a`)).toMatchObject({
    url: next,
    author_ref: 'UBOB0001'
  })
  expect(talkOfMessage(tx, `slack:${DM}#wait:a`)?.items.at(-1)?.url).toBe(next)
  pulse.close()
  store.close()
})

const REPO = 'https://gitlab.com/acme/shop/-/merge_requests'
/** A comment on an MR as Orca+ cards it. */
const comment = (note: number, mr: number, text: string, extra: object = {}): string =>
  JSON.stringify({
    channel: 'gitlab',
    ts: `note:${note}`,
    threadTs: null,
    author: 'Ann',
    authorSlackId: null,
    at: at + note * 1000,
    text,
    permalink: `${REPO}/${mr}#note_${note}`,
    ...extra
  })
/** Every row of the inbox read in this order, and the talk each comment is on. */
function talksOf(rows: [id: string, ref: string, from: number, until: number | null][]) {
  const { store, pulse } = openBases()
  pulse.close()
  const tx = store.as('test')
  for (const [id, ref_id, created_at, done_at] of rows) {
    INBOX_CARDS.apply({ id, kind: 'hq-intake', ref_id, created_at, done_at }, tx)
  }
  const talk = (note: number) =>
    readTalk(
      tx,
      String(tx.all('SELECT talk_id FROM talks_line WHERE ts = ?', `note:${note}`)[0]?.talk_id)
    )!
  return { store, tx, talk }
}

test('a gitlab comment joins the open card of its merge request', () => {
  const rows: Parameters<typeof talksOf>[0] = [
    ['a', comment(1, 7, 'please fix the title'), at, null],
    // Hours later, by another author, naming another MR: the card is still open.
    ['b', comment(2, 7, 'same as in !9, see DEV-1', { author: 'Bob' }), at + 36_000_000, null],
    // A page a chat passed on has no time of writing.
    ['c', comment(3, 7, 'merge it', { at: 0, permalink: `${REPO}/7` }), at + 36_001_000, null]
  ]
  for (const order of [rows, rows.toReversed()]) {
    const { store, tx, talk } = talksOf(order)
    expect(talk(1).items.map(({ text }) => text)).toEqual([
      'please fix the title',
      'same as in !9, see DEV-1',
      'merge it'
    ])
    expect(tx.get('message', 'gitlab:acme/shop!7#note:3')).toMatchObject({
      channel: 'gitlab',
      conversation_key: 'gitlab:acme/shop!7',
      external_id: 'note:3',
      at: at + 36_001_000
    })
    store.close()
  }
})

test('two merge requests of one repository stay two talks', () => {
  const { store, talk } = talksOf([
    ['a', comment(1, 7, 'please fix the title'), at, null],
    ['b', comment(2, 8, 'please fix the title'), at + 1000, null],
    ['c', comment(3, 7, 'x', { permalink: `${REPO.replace('shop', 'site')}/7` }), at + 2000, null],
    ['d', comment(4, 7, 'x', { permalink: null }), at + 3000, null]
  ])
  expect(new Set([1, 2, 3, 4].map((note) => talk(note).id)).size).toBe(4)
  store.close()
})

test('a request on a merge request is never hidden', () => {
  const { store, talk } = talksOf([
    ['a', comment(1, 7, 'please fix the title'), at, at + 60_000],
    // He was done with the first one a second before.
    ['b', comment(2, 7, 'ok'), at + 61_000, null],
    ['c', comment(3, 7, 'thanks'), at + 62_000, null]
  ])
  expect(talk(1).unread).toBe(false)
  expect(talk(2)).toMatchObject({ shown: true, unread: true })
  expect(talk(2).id).not.toBe(talk(1).id)
  expect(talk(3).items.map(({ kind, doneAt }) => [kind, doneAt])).toEqual([
    ['said', null],
    ['said', null]
  ])
  store.close()
})
