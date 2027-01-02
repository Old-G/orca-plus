import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/database/journal-domain-schema'
import { readJournalSqlDatabase } from '../../native-chat/agent-session-journal/chat-reads/journal-sql-database-read'
import { PulseDb, pulseDbPath } from '../pulse/pulse-db'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  recordPeerQuestionOut,
  settlePeerQuestionsOut
} from '../../runtime/orchestration/federation/peer-mail/peer-questions-out'
import { chatPulseHold, chatQuestionHold } from './chat-pulse-hold'
import {
  chatRetentionSwitch,
  loadChatArchiveCheck,
  readChatRetentionSettings
} from './chat-retention-config'
import { runChatRetention, type ChatRetentionDeps } from './chat-retention-run'
import {
  CHAT_RETENTION_KEEP_MS,
  chatKeptBecause,
  chatRuns,
  retentionChats,
  type ChatRetentionFacts,
  type ChatRetentionRecord
} from './chat-retention-selection'

const DAY = 86_400_000
const NOW = 1_000 * DAY
const OLD = NOW - 20 * DAY

// The selection reads only these fields of a record.
const record = (sessionId: string, over: Record<string, unknown> = {}) =>
  ({ sessionId, createdAt: OLD, updatedAt: OLD, ...over }) as unknown as ChatRetentionRecord

const cleared = (to: string) => ({
  command: 'clear',
  phase: 'committed',
  replacementSessionId: to
})

const facts = (over: Partial<ChatRetentionFacts> = {}): ChatRetentionFacts => ({
  journalActivityAt: () => OLD,
  queued: () => false,
  tab: () => false,
  running: () => false,
  automation: () => false,
  archived: () => true,
  unreadable: () => false,
  exists: () => true,
  ...over
})

const rootOf = (roots: Record<string, string>) => (id: string) => roots[id] ?? id

const verdict = (over: Partial<ChatRetentionFacts>, rec = record('a')) =>
  chatKeptBecause(retentionChats([rec], rootOf({}), facts(over))[0]!, NOW)

describe('which chats are old enough to delete', () => {
  it('deletes a quiet chat nothing holds', () => {
    expect(verdict({})).toBeNull()
  })

  it('counts the newest of journal activity, last turn, update, reopening and creation', () => {
    const fresh = NOW - CHAT_RETENTION_KEEP_MS + 1
    expect(verdict({ journalActivityAt: () => fresh })).toBe('fresh')
    expect(verdict({}, record('a', { lastTurn: { state: 'settled', at: fresh } }))).toBe('fresh')
    expect(verdict({}, record('a', { updatedAt: fresh }))).toBe('fresh')
    expect(verdict({}, record('a', { createdAt: fresh }))).toBe('fresh')
    expect(verdict({}, record('a', { reopenedAt: fresh }))).toBe('fresh')
    expect(verdict({}, record('a', { teammateReopenedAt: fresh }))).toBe('fresh')
    expect(verdict({ journalActivityAt: () => NOW - CHAT_RETENTION_KEEP_MS - 1 })).toBeNull()
  })

  it.each([
    ['tab', { tab: () => true }],
    ['running', { running: () => true }],
    ['queued', { queued: () => true }],
    ['automation', { automation: () => true }],
    ['archive', { archived: () => false }],
    ['unreadable', { unreadable: () => true }]
  ] as const)('keeps a chat for %s', (reason, over) => {
    expect(verdict(over)).toBe(reason)
  })

  it('treats a /clear lineage as one chat: one fresh, open or unarchived member keeps all', () => {
    const records = [record('a', { conversationCommand: cleared('b') }), record('b')]
    const of = (over: Partial<ChatRetentionFacts>) => {
      const chats = retentionChats(records, rootOf({ b: 'a' }), facts(over))
      expect(chats.map((chat) => chat.sessionIds)).toEqual([['a', 'b']])
      return chatKeptBecause(chats[0]!, NOW)
    }
    expect(of({})).toBeNull()
    expect(of({ journalActivityAt: (id) => (id === 'b' ? NOW : OLD) })).toBe('fresh')
    expect(of({ tab: (id) => id === 'a' })).toBe('tab')
    expect(of({ archived: (id) => id === 'b' })).toBe('archive')
  })

  it('keeps a lineage whose successor was not in the records it was read from', () => {
    const chats = retentionChats(
      [record('a', { conversationCommand: cleared('b') })],
      rootOf({}),
      facts()
    )
    expect(chatKeptBecause(chats[0]!, NOW)).toBe('changed')
  })
})

describe('a run', () => {
  const chat = (id: string, over: Partial<ChatRetentionFacts> = {}) =>
    retentionChats([record(id)], rootOf({}), facts(over))[0]!

  function harness(ids: string[], over: Partial<ChatRetentionDeps> = {}) {
    const removed: string[] = []
    const runs: Parameters<ChatRetentionDeps['runs']['record']>[0][] = []
    let now = NOW
    const deps: ChatRetentionDeps = {
      now: () => now,
      pause: async () => {},
      enabled: () => true,
      open: async () => ({
        scan: async (only) => ids.filter((id) => only?.includes(id) ?? true).map((id) => chat(id)),
        reread: (only) => only.map((id) => chat(id))
      }),
      hold: () => null,
      remove: async (id) => {
        removed.push(id)
        return { outcome: 'deleted' }
      },
      runs: {
        hasDeleted: () => runs.some((run) => run.deleted > 0),
        record: (run) => void runs.push(run)
      },
      ...over
    }
    return { deps, removed, runs, advance: (ms: number) => (now += ms) }
  }

  const many = (count: number) => Array.from({ length: count }, (_, index) => `c${index}`)

  it('deletes two chats on the first run ever, then at most 300 a run', async () => {
    const h = harness(many(400))
    await runChatRetention(h.deps)
    expect(h.removed).toHaveLength(2)
    await runChatRetention(h.deps)
    expect(h.removed).toHaveLength(302)
    expect(h.runs.map((run) => run.deleted)).toEqual([2, 300])
  })

  it('stays a first run until something was deleted', async () => {
    const h = harness(many(5), { hold: () => 'pinned' })
    await runChatRetention(h.deps)
    expect(h.runs[0]).toMatchObject({ deleted: 0, kept: { pinned: 5 } })
    h.deps.hold = () => null
    await runChatRetention(h.deps)
    expect(h.removed).toHaveLength(2)
  })

  it('stops after five minutes', async () => {
    const h = harness(many(50))
    await runChatRetention(h.deps)
    h.deps.remove = async () => {
      h.advance(60_000)
      return { outcome: 'deleted' }
    }
    expect((await runChatRetention(h.deps))?.deleted).toBe(5)
  })

  const reads = (
    scan: (only: readonly string[] | null) => ReturnType<typeof chat>[],
    reread = (only: readonly string[]) => only.map((id) => chat(id))
  ): ChatRetentionDeps['open'] => {
    return async () => ({ scan: async (only) => scan(only), reread })
  }

  it('reads each chat again before deleting it', async () => {
    const h = harness(['a', 'b'], {
      open: reads((only) =>
        only?.[0] === 'a'
          ? [chat('a', { tab: () => true })]
          : (only ?? ['a', 'b']).map((id) => chat(id))
      )
    })
    await runChatRetention(h.deps)
    expect(h.removed).toEqual(['b'])
    expect(h.runs[0]!.kept).toEqual({ tab: 1 })
  })

  it('hands the delete a check of the chat as it is by then', async () => {
    let open = false
    let pinned = false
    let enabled = true
    const seen: boolean[] = []
    const h = harness(['a'], {
      enabled: () => enabled,
      hold: () => (pinned ? 'pinned' : null),
      open: reads(
        () => [chat('a')],
        () => [chat('a', { tab: () => open })]
      ),
      remove: async (_id, ifStill) => {
        seen.push(ifStill())
        open = true
        seen.push(ifStill())
        open = false
        pinned = true
        seen.push(ifStill())
        pinned = false
        enabled = false
        seen.push(ifStill())
        return { outcome: 'changed' }
      }
    })
    await runChatRetention(h.deps)
    expect(seen).toEqual([true, false, false, false])
    expect(h.runs[0]).toMatchObject({ deleted: 0, kept: { changed: 1 }, stopped: null })
  })

  it('counts a refusal and goes on, but unavailable ends the run', async () => {
    const h = harness(['a', 'b', 'c', 'd'], {
      remove: async (id) =>
        id === 'a'
          ? { outcome: 'refused', reason: 'group' }
          : id === 'b'
            ? { outcome: 'refused', reason: 'home' }
            : { outcome: 'refused', reason: 'unavailable' }
    })
    await runChatRetention(h.deps)
    expect(h.runs[0]).toMatchObject({
      deleted: 0,
      refused: { group: 1, home: 1, unavailable: 1 },
      stopped: 'unavailable'
    })
  })

  it.each([
    [
      'the first read',
      {
        open: async () => {
          throw new Error('no journal')
        }
      }
    ],
    [
      'the hold read',
      {
        hold: () => {
          throw new Error('no pulse')
        }
      }
    ],
    [
      'the second read',
      {
        open: async () => ({
          scan: async (only: readonly string[] | null) => {
            if (only) {
              throw new Error('no journal')
            }
            return [chat('a')]
          },
          reread: () => []
        })
      }
    ]
  ])('keeps everything when %s fails', async (_name, over) => {
    const h = harness(['a', 'b'], over)
    await runChatRetention(h.deps)
    expect(h.removed).toEqual([])
    expect(h.runs[0]!.stopped).toMatch(/^no /)
  })

  it('does nothing when turned off, and stops when turned off midway', async () => {
    const off = harness(['a'], { enabled: () => false })
    expect(await runChatRetention(off.deps)).toBeNull()
    expect(off.runs).toEqual([])
    const midway = harness(['a', 'b'])
    let on = true
    midway.deps.enabled = () => on
    midway.deps.remove = async () => {
      on = false
      return { outcome: 'deleted' }
    }
    expect((await runChatRetention(midway.deps))?.deleted).toBe(1)
  })
})

describe('what pulse holds a chat for', () => {
  const runtime = (over: Record<string, unknown> = {}) =>
    ({
      pulseListDrafts: () => [],
      pulseListJournal: () => [],
      pulseListWaitings: () => [],
      pulseListWorks: () => [],
      ...over
    }) as unknown as Parameters<typeof chatPulseHold>[0]
  const ids = new Set(['a'])

  it('names the pending draft, open report, open waiting and unfinished work', () => {
    expect(chatPulseHold(runtime(), ids)).toBeNull()
    expect(
      chatPulseHold(runtime({ pulseListDrafts: () => [{ call: { agentSessionId: 'a' } }] }), ids)
    ).toBe('draft')
    for (const held of [
      { sessionId: 'a', kind: 'chat.report', needs: 'owner' },
      { sessionId: 'a', kind: 'chat.report-delivery' },
      { refId: 'a', kind: 'chat.report-delivery' }
    ]) {
      const pulseListJournal = (query: Record<string, unknown>) =>
        Object.entries(held).every(([key, value]) => query[key] === value) ? [{}] : []
      expect(chatPulseHold(runtime({ pulseListJournal }), ids)).toBe('report')
    }
    expect(
      chatPulseHold(runtime({ pulseListWaitings: () => [{ agentSessionId: 'a' }] }), ids)
    ).toBe('waiting')
    const works = (state: string) => ({ pulseListWorks: () => [{ state, chats: ['a'] }] })
    expect(chatPulseHold(runtime(works('active')), ids)).toBe('work')
    expect(chatPulseHold(runtime(works('done')), ids)).toBeNull()
  })

  it('asks the journal for an owner party, which covers owner:reply', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-chat-retention-'))
    const db = new PulseDb(pulseDbPath(dir))
    db.recordJournal([
      {
        workspace: 'acme',
        kind: 'chat.report',
        project: 'acme-api',
        address: null,
        sessionId: 'a',
        personId: null,
        title: 'Reply?',
        needs: 'owner:reply',
        replyTo: null,
        refKind: null,
        refId: null,
        source: 'chat-finished',
        dedupeKey: 'k',
        status: 'open',
        at: 1
      }
    ])
    expect(chatPulseHold(runtime({ pulseListJournal: db.listJournal.bind(db) }), ids)).toBe(
      'report'
    )
    db.close()
    await rm(dir, { recursive: true, force: true })
  })
})

describe('a question out to a paired computer', () => {
  const sessions = ['a', 'b']

  it('holds the chat until it is answered, and a failed read is not «none»', () => {
    const db = new OrchestrationDb(':memory:')
    const runtime = { getExistingOrchestrationDbForReceipts: () => db }
    expect(chatQuestionHold(runtime, sessions)).toBeNull()
    recordPeerQuestionOut(db, {
      messageId: 'm1',
      conversationId: 'c1',
      environmentId: 'env',
      peerFingerprint: 'fp',
      asker: 'orca_session_id:b'
    })
    expect(chatQuestionHold(runtime, sessions)).toBe('question')
    expect(chatQuestionHold(runtime, ['other'])).toBeNull()
    settlePeerQuestionsOut(db, 'c1', { replyTo: 'm1', threadId: null })
    expect(chatQuestionHold(runtime, sessions)).toBeNull()
    db.close()
    expect(() => chatQuestionHold(runtime, sessions)).toThrow()
    expect(
      chatQuestionHold({ getExistingOrchestrationDbForReceipts: () => null }, sessions)
    ).toBeNull()
  })
})

describe('settings and the external archive', () => {
  let dir = ''
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('is off until the file turns it on, and throws on a file it cannot understand', async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-chat-retention-'))
    expect(readChatRetentionSettings(dir)).toEqual({ enabled: false, archiveIndex: null })
    const file = join(dir, 'orca-plus-chat-retention.json')
    await writeFile(file, '{"enabled":true,"archiveIndex":"/x/_archived.json"}')
    expect(readChatRetentionSettings(dir)).toEqual({
      enabled: true,
      archiveIndex: '/x/_archived.json'
    })
    for (const bad of [
      '{',
      '[]',
      '{"enabled":"no"}',
      '{"archiveIndex":5}',
      '{"archiveindex":""}'
    ]) {
      await writeFile(file, bad)
      expect(() => readChatRetentionSettings(dir), bad).toThrow()
    }
  })

  it('a run goes off when its settings or its archive change midway', async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-chat-retention-'))
    const file = join(dir, 'orca-plus-chat-retention.json')
    const index = join(dir, '_archived.json')
    await writeFile(index, '{"a":"e1:7"}')
    await writeFile(file, '{"enabled":true}')
    const run = chatRetentionSwitch(dir)
    expect(run.enabled()).toBe(true)
    expect(run.archiveIndex).toBeNull()
    await writeFile(file, JSON.stringify({ enabled: true, archiveIndex: index }))
    expect(run.enabled()).toBe(false)
    const next = chatRetentionSwitch(dir)
    expect(next.enabled()).toBe(true)
    expect(next.archiveIndex).toBe(index)
    await writeFile(index, '{}')
    expect(next.enabled()).toBe(false)
    const last = chatRetentionSwitch(dir)
    expect(last.enabled()).toBe(true)
    await writeFile(file, JSON.stringify({ enabled: false, archiveIndex: index }))
    expect(last.enabled()).toBe(false)
    // Turned off, a run never touches the archive, which may be on a dead mount.
    expect(chatRetentionSwitch(dir).files.map((read) => read.file)).toEqual([file])
  })

  it('passes a chat only when the archive holds its current mark', async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-chat-retention-'))
    const index = join(dir, '_archived.json')
    const state = { epoch: 'e1', lastSequence: 7 }
    const empty = { epoch: 'e1', lastSequence: 0 }
    expect(loadChatArchiveCheck(null)('a', state)).toBe(true)
    // A chat an older Orca saved and this one has not copied in yet: its history is unknown.
    const unconverted = { epoch: null, lastSequence: 0 }
    expect(loadChatArchiveCheck(null)('a', unconverted)).toBe(false)
    expect(loadChatArchiveCheck(null)('a', undefined)).toBe(false)
    expect(loadChatArchiveCheck(index)('a', state)).toBe(false)
    await writeFile(index, '{"a":"e1:7","b":"e1:6"}')
    const archived = loadChatArchiveCheck(index)
    expect(archived('a', state)).toBe(true)
    expect(archived('b', state)).toBe(false)
    expect(archived('c', state)).toBe(false)
    // Nothing to archive yet; a chat with no journal head at all is not proven.
    expect(archived('c', empty)).toBe(true)
    expect(archived('c', unconverted)).toBe(false)
    expect(archived('a', undefined)).toBe(false)
    await writeFile(index, 'not json')
    expect(loadChatArchiveCheck(index)('a', state)).toBe(false)
  })
})

it('reads each chat its mark, activity and whether text is still queued', () => {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  const head = db.prepare(
    'INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,last_activity_at) VALUES(?,?,?,?,?)'
  )
  head.run('a', 'w', 'e1', 3, 50)
  head.run('b', 'w', 'e1', 4, 60)
  const card = db.prepare(
    'INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,state,position,payload_json) VALUES(?,?,?,1,?,1,?)'
  )
  card.run('a', 'e1', 'm1', 'waiting', '{}')
  card.run('b', 'e1', 'm2', 'dispatched', '{}')
  card.run('b', 'old', 'm3', 'waiting', '{}')
  const read = (sessionIds: string[] | null) => {
    const result = readJournalSqlDatabase(db, { kind: 'chat-retention', sessionIds })
    return result.kind === 'chat-retention' ? result.chats : null
  }
  expect(read(null)).toEqual([
    ['a', { epoch: 'e1', lastSequence: 3, lastActivityAt: 50, queued: true }],
    ['b', { epoch: 'e1', lastSequence: 4, lastActivityAt: 60, queued: false }]
  ])
  expect(read(['b'])?.map(([id]) => id)).toEqual(['b'])
  db.close()
})

it('keeps its runs in the pulse database and remembers that one deleted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-chat-retention-'))
  const db = new PulseDb(pulseDbPath(dir))
  const run = { at: 1, deleted: 0, refused: { group: 1 }, kept: { fresh: 2 }, stopped: null }
  db.chatRetention.record(run)
  expect(db.chatRetention.hasDeleted()).toBe(false)
  db.chatRetention.record({ ...run, deleted: 2 })
  expect(db.chatRetention.hasDeleted()).toBe(true)
  db.close()
  await rm(dir, { recursive: true, force: true })
})

describe('a chat at work', () => {
  const idle = { loaded: false, relay: undefined, leased: false }
  it('is not one without a relay, a loaded session or a live lease', () => {
    expect(chatRuns(idle)).toBe(false)
  })
  it('is one with any of them', () => {
    for (const seen of [{ loaded: true }, { leased: true }, { relay: {} }]) {
      expect(chatRuns({ ...idle, ...seen }), JSON.stringify(seen)).toBe(true)
    }
  })
})
