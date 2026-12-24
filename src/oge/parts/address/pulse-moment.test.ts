import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { MINUTE, WorksFixture } from '../works/works-fixture'
import { PulseMoment } from './pulse-moment'

let dir: string
let live: WorksFixture
let past: PulseMoment | null = null

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-moment-'))
  live = new WorksFixture(join(dir, 'pulse.db'))
  live.db.exec(`ALTER TABLE waitings ADD COLUMN reply_ts TEXT;
ALTER TABLE waitings ADD COLUMN reply_author_id TEXT; ALTER TABLE waitings ADD COLUMN replied_at INTEGER`)
})
afterEach(() => {
  past?.close()
  past = null
  live.db.close()
  rmSync(dir, { recursive: true, force: true })
})

const at = (minute: number): number => live.start + minute * MINUTE
/** What `query` gives with the base as it stood at that minute. */
function seen(minute: number, query: string): unknown[] {
  past ??= new PulseMoment(join(dir, 'pulse.db'), [
    { work: 'W1', chat: 'a', since: at(0) },
    { work: 'W1', chat: 'b', since: at(20) }
  ])
  past.moveTo(at(minute))
  return past.db
    .prepare(query)
    .all()
    .map((row) => Object.values(row).join(' '))
}

test('nothing later than the moment is seen', () => {
  live.chat('a', { at: at(0) })
  live.chat('b', { at: at(20) })
  live.plan('W1', 'one', 'b', ['a', 'b'])
  live.sent('1.1', '1.2', 'a', at(5))
  live.sent('1.1', '1.3', 'b', at(25))
  live.choice('1.1', 'b', at(26))
  live.wait('w', 'a', at(5))
  live.db.exec(`UPDATE waitings SET status = 'done', resolved_at = ${at(30)}, resolution = 'yes'`)

  const chats = "SELECT session_id FROM sessions WHERE session_id <> 's1'"
  expect(seen(10, chats)).toEqual(['a'])
  expect(seen(10, 'SELECT ts FROM conversation_messages WHERE conversation_id = 1.1')).toEqual([
    '1.2'
  ])
  expect(seen(10, 'SELECT chat FROM router_bindings')).toEqual([])
  expect(seen(10, 'SELECT lead FROM hq_work')).toEqual(['a'])
  expect(seen(10, "SELECT json_extract(card, '$.chats') FROM works")).toEqual(['["a"]'])
  expect(seen(10, "SELECT status, resolution IS NULL FROM waitings WHERE id = 'w'")).toEqual([
    'open 1'
  ])
  expect(seen(31, chats)).toEqual(['a', 'b'])
  expect(seen(31, 'SELECT lead FROM hq_work')).toEqual(['b'])
  expect(seen(31, "SELECT status, resolution FROM waitings WHERE id = 'w'")).toEqual(['done yes'])
})

test('a chat closed later was open, and one opened again is closed until it is seen at work', () => {
  live.chat('a', { at: at(0) })
  live.db.exec(`UPDATE sessions SET state = 'closed', closed_at = ${at(50)} WHERE session_id = 'a';
INSERT INTO chat_events (at, kind, session_id) VALUES (${at(10)}, 'close', 'a'), (${at(50)}, 'close', 'a');
INSERT INTO journal (id, at, kind, session_id) VALUES ('j', ${at(30)}, 'chat.effort', 'a')`)
  const open = "SELECT closed_at IS NULL, state FROM sessions WHERE session_id = 'a'"
  expect([5, 15, 35, 55].map((minute) => seen(minute, open)[0])).toEqual([
    '1 done',
    '0 closed',
    '1 done',
    '0 closed'
  ])
})

test('a chat closed before the moment and reopened today is closed at that moment', () => {
  live.chat('a', { at: at(0) })
  // A letter comes to the closed chat; its own next turn is much later.
  live.db.exec(`INSERT INTO chat_events (at, kind, session_id) VALUES (${at(10)}, 'close', 'a');
INSERT INTO journal (id, at, kind, session_id, source) VALUES ('letter', ${at(25)}, 'chat.message', 'a', 'chat-send'),
  ('held', ${at(28)}, 'chat.report', 'a', 'lead-batch'), ('turn', ${at(50)}, 'chat.report', 'a', 'chat-finished')`)
  const closed = "SELECT closed_at IS NOT NULL FROM sessions WHERE session_id = 'a'"
  expect([5, 30, 55].map((minute) => seen(minute, closed)[0])).toEqual(['0', '1', '0'])
})

test('a Codex chat woken by a letter is open before its first report', () => {
  live.chat('a', { at: at(0) })
  live.db.exec(`UPDATE sessions SET agent = 'codex' WHERE session_id = 'a';
INSERT INTO chat_events (at, kind, session_id) VALUES (${at(10)}, 'close', 'a');
INSERT INTO journal (id, at, kind, session_id, source) VALUES
  ('lead', ${at(22)}, 'chat.message', 'a', 'lead-reassign'), ('letter', ${at(30)}, 'chat.message', 'a', 'chat-send'),
  ('turn', ${at(50)}, 'chat.report', 'a', 'chat-finished')`)
  const closed = "SELECT closed_at IS NOT NULL FROM sessions WHERE session_id = 'a'"
  expect([25, 35].map((minute) => seen(minute, closed)[0])).toEqual(['1', '0'])
})
