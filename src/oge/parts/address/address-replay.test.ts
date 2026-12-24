import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { OgeVerifyContext } from '../../kernel/part'
import { OgeStore } from '../../store/oge-store'
import { talksPart } from '../talks/part'
import { worksPart } from '../works/part'
import { MINUTE, WorksFixture } from '../works/works-fixture'
import { replayAddresses } from './address-replay'

const CHAT = 'aaaaaaaa-1111-4111-8111-111111111111'
const BASE = '2026-12-23-router-pereborka'

let dir: string
let live: WorksFixture
let store: OgeStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-replay-'))
  live = new WorksFixture(join(dir, 'live.db'))
  live.db
    .exec(`CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, kind TEXT, ref_id TEXT, dedupe_key TEXT,
  created_at INTEGER, done_at INTEGER);
ALTER TABLE inbox ADD COLUMN done_action TEXT;
ALTER TABLE chat_events ADD COLUMN detail TEXT; ALTER TABLE chat_events ADD COLUMN ref TEXT;
ALTER TABLE waitings ADD COLUMN sent_ts TEXT; ALTER TABLE waitings ADD COLUMN reply_ts TEXT;
ALTER TABLE waitings ADD COLUMN reply_author_id TEXT; ALTER TABLE waitings ADD COLUMN replied_at INTEGER`)
  store = new OgeStore(join(dir, 'oge.db'), [worksPart, talksPart])
})
afterEach(() => {
  store.close()
  live.db.close()
  rmSync(dir, { recursive: true, force: true })
})

test('the replay reads a frozen copy, not the live base', async () => {
  const at = (minute: number): number => live.start + minute * MINUTE
  const thread = `${Math.floor(at(1) / 1000)}.000100`
  const ts = `${Math.floor(at(30) / 1000)}.000100`
  // The chat wrote in the thread and closed; Orca+ kept that only as the row's last closing.
  live.chat(CHAT, { at: at(0), closed: true })
  live.sent(thread, thread, CHAT, at(1))
  const card = {
    channel: 'C1',
    ts,
    threadTs: thread,
    author: 'Ann',
    authorSlackId: 'UANN',
    at: Math.floor(Number(ts) * 1000),
    text: 'any news?'
  }
  live.db
    .prepare('INSERT INTO inbox (id, kind, ref_id, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('a', 'hq-intake', JSON.stringify(card), `hq-intake:C1:${ts}`, at(30))
  mkdirSync(join(dir, BASE))
  const head = 'key\ttime\tright_chat\tlabel'
  const time = new Date(at(31) + 3 * 60 * MINUTE).toISOString().slice(0, 19).replace('T', ' ')
  writeFileSync(join(dir, BASE, 'base-21.tsv'), `${head}\n`)
  writeFileSync(
    join(dir, BASE, 'base-22-23.tsv'),
    `${head}\nslack:C1:${ts}\t${time}\tnone existed\tNEW_RIGHT\n`
  )
  const frozenDir = join(dir, 'frozen')
  mkdirSync(frozenDir)
  for (const db of [live.db, store.db]) {
    db.exec('PRAGMA journal_mode = DELETE')
  }
  copyFileSync(join(dir, 'live.db'), join(frozenDir, 'pulse.db'))
  copyFileSync(join(dir, 'oge.db'), join(frozenDir, 'oge.db'))
  const context: OgeVerifyContext = {
    tx: store.as('test'),
    pulseDb: join(dir, 'live.db'),
    runsDir: dir,
    args: [],
    frozenDir
  }

  const before = await replayAddresses(context)
  expect(before[0]).toBe('REPLAY found=0 false=0 auto=0')
  expect(before.at(-1)).toBe('BASE rows=1 unread=0')

  live.db.exec("UPDATE sessions SET state = 'working', closed_at = NULL")
  expect(await replayAddresses(context)).toEqual(before)
  // The same reopening does change the answer once it is in the copy.
  copyFileSync(join(dir, 'live.db'), join(frozenDir, 'pulse.db'))
  expect((await replayAddresses(context))[0]).toBe('REPLAY found=0 false=1 auto=0')

  await expect(replayAddresses({ ...context, frozenDir: undefined })).rejects.toThrow('frozenDir')
  await expect(
    replayAddresses({ ...context, pulseDb: join(frozenDir, 'pulse.db') })
  ).rejects.toThrow('is the live base')
})
