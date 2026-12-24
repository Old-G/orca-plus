import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { OgeService } from '../../kernel/part'
import { readOgeConfig } from '../../run/oge-config'
import { runPass } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import { addLine } from '../talks/talk-store'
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
  vi.useRealTimers()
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
    JSON.stringify({ pulseDb: '/p.db', runsDir: '/runs', ...extra })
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

  const { v, at, hints } = cardHints(dir, 5)
  expect({ v, at }).toEqual({ v: 1, at: 5 })
  expect(hints['card-1']).toMatchObject({ trust: 'exact', chat: 'a' })
  expect(hints['card-2']).toMatchObject({ trust: 'hint', chat: 'a' })
  expect(Object.keys(hints)).toHaveLength(2)
})

test('nobody known is an answer too, and the earliest answer speaks for a card', async () => {
  live.chat('a')
  live.sent('1.1', '1.2', 'a', live.start)
  await look()
  comes('7.7', null, 'card-1')
  comes('1.3', '1.1', 'card-1', 'and this')
  await look()
  store.as('test').all("UPDATE address_first SET at = at - 1000 WHERE trust = 'sort'")
  const { hints } = cardHints(dir, 5)
  expect(hints).toEqual({ 'card-1': { trust: 'sort', chat: null, name: null } })
})

test('an answer that grew keeps the hint of its card', async () => {
  await look()
  comes('7.1', null, 'card-1', 'yes', 'wait:card-1')
  await look()
  comes('7.2', null, 'card-1', 'yes, and more', 'wait:card-1')
  expect(Object.keys(cardHints(dir, 5).hints)).toEqual(['card-1'])
})

test('a folded conversation with a link in a later reply is known by its card alone', async () => {
  live.chat('a')
  live.sent('1700000000.000001', '1700000000.000002', 'a', live.start)
  await look()
  const link = 'https://acme.slack.com/archives/C1/p1700000000000001'
  comes('5.5', '5.5', 'card-1', `Ann: any news?\nAnn: see ${link}`, 'card:5.5')
  await look()
  expect(cardHints(dir, 5).hints).toEqual({
    'card-1': { trust: 'exact', chat: 'a', name: 'acme/a' }
  })
})

test('the switch in config.json works while OGE runs', () => {
  vi.useFakeTimers()
  service = startHintFile({ home: dir })
  expect(existsSync(file())).toBe(false)
  config({})
  vi.advanceTimersByTime(12_000)
  expect(existsSync(file())).toBe(false)
  config({ cardHint: true })
  vi.advanceTimersByTime(12_000)
  expect(JSON.parse(readFileSync(file(), 'utf8'))).toMatchObject({ v: 1, hints: {} })
  expect(service.problem()).toBeNull()
  config({})
  vi.advanceTimersByTime(12_000)
  expect(existsSync(file())).toBe(false)
  config({ cardHint: true })
  vi.advanceTimersByTime(12_000)
  service.stop()
  expect(existsSync(file())).toBe(false)
})

test('a broken config is named and stops nothing', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  writeFileSync(join(dir, 'config.json'), '{')
  service = startHintFile({ home: dir })
  expect(service.problem()).toMatch(/JSON/)
})

test('the switch changes nothing else in the config', () => {
  config({ cardHint: true })
  expect(readOgeConfig({ OGE_HOME: dir })).toEqual({
    home: dir,
    pulseDb: '/p.db',
    runsDir: '/runs',
    port: undefined
  })
})
