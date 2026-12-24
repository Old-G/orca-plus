import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { OgeService } from '../../kernel/part'
import { readOgeConfig } from '../../run/oge-config'
import { runLoop } from '../../run/oge-loop'
import { runPass } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import type { OgeRow } from '../../store/oge-tx'
import { addLine } from '../talks/talk-store'
import { INBOX_CARDS } from '../talks/inbox-cards'
import { talksPart } from '../talks/part'
import { worksPart } from '../works/part'
import { WorksFixture } from '../works/works-fixture'
import { cardHints, startHintFile } from './hint-file'
import { addressPart } from './part'

const PARTS = [worksPart, talksPart, addressPart]
let dir: string
let live: WorksFixture
let store: OgeStore
let service: OgeService | null = null

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-hint-'))
  mkdirSync(join(dir, 'runs'))
  live = new WorksFixture(join(dir, 'pulse.db'))
  store = new OgeStore(join(dir, 'oge.db'), PARTS)
})
afterEach(() => {
  vi.restoreAllMocks()
  service?.stop()
  service = null
  live.db.close()
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

async function look(): Promise<void> {
  const result = await runPass({
    store,
    pulseDb: join(dir, 'pulse.db'),
    runsDir: join(dir, 'runs'),
    parts: [worksPart, addressPart]
  })
  expect(result.errors).toEqual({})
}

/** Ann's message at `ts`, on the card `card`. */
function comes(
  ts: string,
  root: string | null,
  card: string,
  text = 'any news?',
  summary: string | null = null
): void {
  addLine(store.as('test'), {
    channel: 'C1',
    ts,
    root,
    author: 'U1',
    authorId: 'U1',
    authorName: 'Ann',
    at: Date.now() + 1,
    text,
    attached: 0,
    url: null,
    summary,
    answer: false,
    card,
    cardAt: Date.now() + 1,
    doneAt: null
  })
}

const config = (extra: object): void =>
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ pulseDb: join(dir, 'pulse.db'), runsDir: join(dir, 'runs'), ...extra })
  )
const file = (): string => join(dir, 'hints.json')

test('the file holds the first answers of open cards, whatever happens to the chat later', async () => {
  live.chat('a')
  live.sent('1.1', '1.2', 'a', live.start)
  await look()
  comes('1.3', '1.1', 'card-1')
  comes('9.9', null, 'card-2')
  comes('8.8', null, 'card-3')
  await look()
  store
    .as('test')
    .all(
      "UPDATE address_first SET trust = 'hint', chat = 'a' WHERE message_id IN (SELECT message_id FROM talks_line WHERE card = 'card-2')"
    )
  store.as('test').all("UPDATE talks_line SET done_at = 1 WHERE card = 'card-3'")
  live.chat('a', { closed: true })
  live.db.exec(`UPDATE sessions SET last_activity_at = ${Date.now()}`)
  await look()

  const { v, at, goodAt, hints } = cardHints(dir, 5, 4)
  expect({ v, at, goodAt }).toEqual({ v: 1, at: 5, goodAt: 4 })
  expect(hints['card-1']).toMatchObject({ trust: 'exact', chat: 'a' })
  expect(hints['card-2']).toMatchObject({ trust: 'hint', chat: 'a' })
  expect(Object.keys(hints)).toHaveLength(2)
})

test('a comment on an MR names its chat, or only the work of a chat that is closed', async () => {
  const mr = (iid: number): string => `https://gitlab.com/acme/shop/-/merge_requests/${iid}`
  live.chat('maker')
  live.chat('gone', { closed: true })
  live.report('maker', `opened ${mr(7)}`, live.start)
  live.report('gone', `opened ${mr(8)}`, live.start + 1)
  await look()
  for (const iid of [7, 8]) {
    const at = Date.now() + 1
    const card = { channel: 'gitlab', ts: `note:${iid}`, author: 'Ann', at, text: 'any news?' }
    const ref_id = JSON.stringify({ ...card, permalink: `${mr(iid)}#note_${iid}` })
    const row = { id: `card-${iid}`, kind: 'hq-intake', created_at: at, done_at: null, ref_id }
    INBOX_CARDS.apply(row, store.as('test'))
  }
  await look()
  const { hints, talks } = cardHints(dir, 5, 4)
  expect(hints).toEqual({
    'card-7': { trust: 'hint', chat: 'maker', name: 'acme/maker' },
    'card-8': { trust: 'sort', chat: null, name: null, work: 'acme/gone' }
  })
  expect(talks.map(({ cards }) => cards)).toEqual([['card-7'], ['card-8']])
})

test('nobody known is an answer too, and the earliest answer speaks for a card', async () => {
  live.chat('a')
  live.sent('1.1', '1.2', 'a', live.start)
  live.chat('b')
  live.sent('2.1', '2.2', 'b', live.start) // a channel of two works is of neither
  await look()
  comes('7.7', null, 'card-1')
  comes('1.3', '1.1', 'card-1', 'and this')
  await look()
  store.as('test').all("UPDATE address_first SET at = at - 1000 WHERE trust = 'sort'")
  const { hints } = cardHints(dir, 5, 4)
  expect(hints).toEqual({ 'card-1': { trust: 'sort', chat: null, name: null } })
})

test('an answer that grew keeps the hint of its card', async () => {
  await look()
  comes('7.1', null, 'card-1', 'yes', 'wait:card-1')
  await look()
  comes('7.2', null, 'card-1', 'yes, and more', 'wait:card-1')
  expect(Object.keys(cardHints(dir, 5, 4).hints)).toEqual(['card-1'])
})

test('a folded conversation with a link in a later reply is known by its card alone', async () => {
  live.chat('a')
  live.sent('1700000000.000001', '1700000000.000002', 'a', live.start)
  await look()
  const link = 'https://acme.slack.com/archives/C1/p1700000000000001'
  comes('5.5', '5.5', 'card-1', `Ann: any news?\nAnn: see ${link}`, 'card:5.5')
  await look()
  expect(cardHints(dir, 5, 4).hints).toEqual({
    'card-1': { trust: 'exact', chat: 'a', name: 'acme/a' }
  })
})

test('the hint file lists the cards of one talk', async () => {
  await look()
  comes('100.1', '90.1', 'card-1', 'please check the billing page')
  comes('101.1', '90.1', 'card-2', 'it is the page with the invoices')
  comes('102.1', '50.1', 'card-3', 'and another thing')
  comes('103.1', null, 'card-4', 'done long ago')
  store.as('test').all("UPDATE talks_line SET done_at = 1 WHERE card = 'card-4'")
  // No answer yet: the cards are listed all the same.
  const { talks, hints } = cardHints(dir, 5, 4)
  expect(talks).toEqual([
    { id: 'talk:C1:100.1', cards: ['card-1', 'card-2'] },
    { id: 'talk:C1:102.1', cards: ['card-3'] }
  ])
  expect(hints).toEqual({})
})

/** Ann's lines in one DM, a card each, as the reader takes them in; `done` closes the card of that name. */
function dmCards(...steps: ([card: string, minute: number, text: string] | { done: string })[]) {
  const tx = store.as('test')
  const start = Date.now()
  const rows = new Map<string, OgeRow>()
  for (const step of steps) {
    if ('done' in step) {
      INBOX_CARDS.apply({ ...rows.get(step.done)!, done_at: start }, tx)
      continue
    }
    const [id, minute, text] = step
    const at = start + minute * 60_000
    const body = {
      channel: 'D0ACME0001',
      ts: `${at / 1000}`,
      threadTs: null,
      author: 'Ann',
      at,
      text
    }
    const row = {
      id,
      kind: 'hq-intake',
      created_at: at,
      done_at: null,
      ref_id: JSON.stringify(body)
    }
    rows.set(id, row)
    INBOX_CARDS.apply(row, tx)
  }
  return cardHints(dir, 5, 4).talks.map(({ cards }) => cards)
}

test('a second dm line joins the open card at once', () => {
  expect(
    dmCards(['card-1', 0, 'please send the export'], ['card-2', 9, 'it is the one from May'])
  ).toEqual([['card-1', 'card-2']])
})

test('a line after done starts a new card', () => {
  expect(
    dmCards(['card-1', 0, 'please send the export'], { done: 'card-1' }, [
      'card-2',
      2,
      'it is the one from May'
    ])
  ).toEqual([['card-2']])
})

test('a new matter in the same dm stays a separate card', () => {
  expect(
    dmCards(
      ['card-1', 0, 'please send the export for Acme'],
      ['card-2', 2, 'can you check why the printer in the hall is silent?'],
      ['card-3', 3, 'Separately, who has the keys?']
    )
  ).toEqual([['card-1'], ['card-2'], ['card-3']])
})

test('a known work whose chat is closed is named with an offer of a new chat', async () => {
  live.plan('W1', 'billing', null, ['worker'])
  live.chat('worker', { closed: true })
  live.chat('alone', { closed: true })
  live.chat('open')
  live.sent('1.1', '1.2', 'worker', live.start)
  live.sent('2.1', '2.2', 'alone', live.start)
  live.sent('3.1', '3.2', 'open', live.start)
  await look()
  comes('1.3', '1.1', 'card-1')
  comes('2.3', '2.1', 'card-2')
  comes('3.3', '3.1', 'card-3')
  comes('9.9', null, 'card-4')
  await look()
  const { hints } = cardHints(dir, 5, 4)
  expect(hints['card-1']).toMatchObject({ work: 'billing' })
  expect(hints['card-2']).toMatchObject({ work: 'acme/alone' })
  expect(hints['card-3']).toEqual({ trust: 'exact', chat: 'open', name: 'acme/open' })
  expect(hints['card-4']).toEqual({ trust: 'sort', chat: null, name: null })
})

test('the card reader of Orca+ still takes the hint file', async () => {
  live.chat('gone', { closed: true })
  live.chat('a')
  live.sent('1.1', '1.2', 'gone', live.start)
  live.sent('2.1', '2.2', 'a', live.start)
  await look()
  comes('1.3', '1.1', 'card-1')
  comes('2.3', '2.1', 'card-2')
  await look()
  config({ cardHint: true })
  service = startHintFile({ home: dir })
  service.looked!(Date.now())
  const saved = JSON.parse(readFileSync(file(), 'utf8'))
  // The conditions of src/main/hq-today/oge-hints.ts in Orca+, which is on another branch.
  expect(saved.v).toBe(1)
  expect(Math.abs(Date.now() - saved.at)).toBeLessThan(120_000)
  expect(Object.keys(saved.hints)).toEqual(expect.arrayContaining(['card-1', 'card-2']))
  for (const hint of Object.values<Record<string, unknown>>(saved.hints)) {
    expect(['exact', 'hint', 'sort']).toContain(hint.trust)
    expect(hint.trust === 'sort' || typeof hint.chat === 'string').toBe(true)
    expect(hint.chat === null || typeof hint.chat === 'string').toBe(true)
    expect(hint.name === null || typeof hint.name === 'string').toBe(true)
  }
})

test('the hint file keeps the time of the last good read', async () => {
  config({ cardHint: true })
  const seen: { at: number; goodAt: number }[] = []
  await runLoop(readOgeConfig({ OGE_HOME: dir }), PARTS, 'test', {
    everyMs: 5,
    usage: async () => {
      if (existsSync(file())) {
        seen.push(JSON.parse(readFileSync(file(), 'utf8')))
      }
      if (seen.length === 1) {
        live.db.exec('ALTER TABLE people RENAME TO people_gone')
      }
      if (seen.length === 3) {
        writeFileSync(join(dir, 'STOP'), '')
      }
      return { rssMb: 50, swapMb: 100 }
    }
  })
  const [good, failed, later] = seen
  expect(good!.goodAt).toBeGreaterThan(0)
  expect(failed!.goodAt).toBe(good!.goodAt)
  expect(later!.goodAt).toBe(good!.goodAt)
  expect(later!.at).toBeGreaterThan(good!.at)
  expect(existsSync(file())).toBe(false)
})

test('the switch in config.json works while OGE runs', () => {
  service = startHintFile({ home: dir })
  service.looked!(1)
  expect(existsSync(file())).toBe(false)
  config({})
  service.looked!(1)
  expect(existsSync(file())).toBe(false)
  config({ cardHint: true })
  service.looked!(1)
  expect(JSON.parse(readFileSync(file(), 'utf8'))).toMatchObject({ v: 1, hints: {}, talks: [] })
  expect(service.problem()).toBeNull()
  config({})
  service.looked!(1)
  expect(existsSync(file())).toBe(false)
  config({ cardHint: true })
  service.looked!(1)
  service.stop()
  expect(existsSync(file())).toBe(false)
})

test('a broken config is named and stops nothing', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  writeFileSync(join(dir, 'config.json'), '{')
  service = startHintFile({ home: dir })
  service.looked!(1)
  expect(service.problem()).toMatch(/JSON/)
})

test('the switch changes nothing else in the config', () => {
  config({ cardHint: true })
  expect(readOgeConfig({ OGE_HOME: dir })).toEqual({
    home: dir,
    pulseDb: join(dir, 'pulse.db'),
    runsDir: join(dir, 'runs'),
    port: undefined
  })
})
