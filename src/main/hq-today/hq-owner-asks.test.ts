import { afterAll, afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { pulseOwnerAsksSeen } from '../orca-plus/pulse/pulse-owner-asks-seen'
import type { JournalOwnerAsk } from '../native-chat/agent-session-journal/journal-owner-asks'
import { hqOwnerAskOutcome } from '../../shared/hq-owner-asks'
import { pulseChatEvents } from '../orca-plus/pulse/pulse-chat-events'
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
  seen.note('chat', [{ askId: 'read', outcome: 'answered:read' }], T + 10)
  seen.note('chat', [{ askId: 'read', outcome: 'answered:read' }], T + 99)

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
  seen.note('chat', [{ askId: 'unread', outcome: 'answered:unread' }], T + 101)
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

it('shows the answer to a refused message he sent again, though he had seen the refusal', async () => {
  let now: JournalOwnerAsk = ask('card', T + 1, 'notSent')
  const service = new HqOwnerAsks(async () => ({
    chats: [{ sessionId: 'chat', version: now.state, asks: [now] }],
    gone: []
  }))
  const seen = open()
  seen.startedAt(T)
  const look = async (at: number) => [
    (await service.list(seen, at))[0]!.seenAt,
    (await service.unreadChats(seen, at))!.size
  ]
  expect(await look(T + 10)).toEqual([null, 0])
  seen.note(
    'chat',
    [{ askId: 'card', outcome: hqOwnerAskOutcome({ ...now, state: 'notSent' }) }],
    T + 11
  )
  expect(await look(T + 20)).toEqual([T + 11, 0])
  now = { ...now, state: 'answered', itemId: 'retry', answerItemId: 'words' }
  expect(await look(T + 5_000)).toEqual([null, 1])
})

it('asks the journal for the chats he opened himself', async () => {
  const seen = open()
  seen.startedAt(T)
  const events = pulseChatEvents(() => core!)
  events.opened('his', true, T + 1)
  events.opened('night-run', false, T + 1)
  let asked: readonly string[] = []
  await new HqOwnerAsks(async (_since, _known, opened) => {
    asked = opened
    return { chats: [], gone: [] }
  }).list(seen, T + 2)
  expect(asked).toEqual(['his'])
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

it('reads nothing while the outline is off, and is as he left it after a restart', async () => {
  let reads = 0
  const service = new HqOwnerAsks(async () => {
    reads++
    const asks = [ask('before', T - HOUR, 'answered'), ask('after', T + 1, 'answered')]
    return { chats: [{ sessionId: 'chat', version: '1', asks }], gone: [] }
  })
  let seen = open()
  const listed = async (now: number) => (await service.list(seen, now)).map((row) => row.askId)
  expect([seen.shown(), await listed(T), reads]).toEqual([true, ['after'], 1])
  expect(await service.unreadChats(seen, T + 1)).toEqual(new Set(['chat']))
  seen.show(false, T + 3)
  seen = open()
  expect([seen.shown(), await listed(T + 9_000), reads]).toEqual([false, [], 1])
  // Off, the cleanup is as it was: also right after a restart, before any read.
  expect(await service.unreadChats(seen, T + 9_000)).toEqual(new Set())
  expect(await new HqOwnerAsks(async () => ({ chats: [], gone: [] })).unreadChats(seen)).toEqual(
    new Set()
  )
  seen.show(true, T + 10_000)
  expect([seen.shown(), await listed(T + 10_001), reads]).toEqual([true, ['after'], 2])
})
