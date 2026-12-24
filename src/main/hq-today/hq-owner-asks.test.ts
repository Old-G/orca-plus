import { afterAll, afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { pulseOwnerAsksSeen } from '../orca-plus/pulse/pulse-owner-asks-seen'
import type { JournalOwnerAsk } from '../native-chat/agent-session-journal/journal-owner-asks'
import { HqOwnerAsks } from './hq-owner-asks'

const T = 1_798_000_000_000
const HOUR = 3_600_000
const folder = mkdtempSync(join(tmpdir(), 'owner-asks-'))
let core: PulseCore | null = null
const open = () => {
  core?.close()
  core = new PulseCore(join(folder, 'pulse.db'), { now: () => T, newId: () => 'x' })
  return pulseOwnerAsksSeen(() => core!)
}
afterEach(() => {
  core?.close()
  core = null
  rmSync(join(folder, 'pulse.db'), { force: true })
})
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const ask = (askId: string, askedAt: number, state: JournalOwnerAsk['state']): JournalOwnerAsk => ({
  askId,
  sessionId: 'chat',
  askedAt,
  text: askId,
  state,
  answeredAt: null,
  itemId: askId,
  answerItemId: null
})

it('remembers what he read across a restart, and starts with nothing from before', async () => {
  const asks = [
    ask('before', T - 1, 'answered'),
    ask('read', T + 1, 'answered'),
    ask('unread', T + 2, 'answered'),
    ask('waits', T + 3, 'waiting')
  ]
  const read = async () => ({ chats: [{ sessionId: 'chat', version: '1', asks }], gone: [] })
  let seen = open()
  expect(seen.startedAt(T)).toBe(T)
  seen.note('chat', ['read'], T + 10)
  seen.note('chat', ['read'], T + 99)

  seen = open()
  const list = await new HqOwnerAsks(read).list(seen, T + 100)
  expect(list.map((row) => [row.askId, row.seenAt])).toEqual([
    ['read', T + 10],
    ['unread', null],
    ['waits', null]
  ])
  const unreadAt = async (now: number) => {
    const asked = new HqOwnerAsks(read)
    await asked.list(seen, now)
    return [...((await asked.unreadChats(seen, now)) ?? ['unknown'])]
  }
  expect(await unreadAt(T + 100)).toEqual(['chat'])
  // An unread answer holds its chat open for a day, no longer.
  expect(await unreadAt(T + 25 * HOUR)).toEqual([])
  seen.note('chat', ['unread'], T + 101)
  expect(await unreadAt(T + 102)).toEqual([])
})

it('does not say «nothing unread» before the journal was read once', async () => {
  const seen = open()
  seen.startedAt(T)
  let ready = false
  const asked = new HqOwnerAsks(async () => {
    if (!ready) {
      throw new Error('not open yet')
    }
    return {
      chats: [{ sessionId: 'chat', version: '1', asks: [ask('q', T + 1, 'answered')] }],
      gone: []
    }
  })
  expect(await asked.unreadChats(seen, T + 10)).toBeNull()
  await expect(asked.list(seen, T + 20)).rejects.toThrow()
  expect(await asked.unreadChats(seen, T + 30)).toBeNull()
  // The read that call began.
  await expect(asked.list(seen, T + 30)).rejects.toThrow()
  ready = true
  await asked.list(seen, T + 40)
  expect([...((await asked.unreadChats(seen, T + 50)) ?? [])]).toEqual(['chat'])
})

it('drops a message once its window is over and gives up on one no turn took', async () => {
  const asks = [ask('old', T + 1, 'answered'), ask('lost', T + 2 * HOUR, 'lost')]
  const known: unknown[] = []
  const service = new HqOwnerAsks(async (_since, versions) => {
    known.push(versions)
    return { chats: versions.length ? [] : [{ sessionId: 'chat', version: '1', asks }], gone: [] }
  })
  const seen = open()
  seen.startedAt(T)
  const states = async (now: number) =>
    (await service.list(seen, now)).map((row) => [row.askId, row.state])
  expect(await states(T + 2 * HOUR + 1)).toEqual([
    ['old', 'answered'],
    ['lost', 'waiting']
  ])
  expect(await states(T + 97 * HOUR)).toEqual([['lost', 'stopped']])
  expect(known).toEqual([[], [['chat', '1']]])
})
