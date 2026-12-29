import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../../../shared/agent-session/journal/agent-journal-turn-lifecycle'
import { runJournalTransaction } from './database/journal-database'
import { writeJournalDomainCurrentItem } from './items/journal-domain-current-item'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import { readJournalSqlDatabase } from './chat-reads/journal-sql-database-read'
import { readLastAnswers } from './journal-chat-lookups'
import { closedChatsDid } from '../../hq-today/hq-closed-did'

let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  migrateJournalDomainSchema(db)
})
afterEach(() => db.close())

function wrote(
  sessionId: string,
  typedBy: AgentJournalMessageItem['typedBy'],
  {
    role = 'user',
    epoch = 'now',
    hidden = false,
    text = 'hello',
    sequence = 1,
    turn,
    inTurnOf
  }: {
    role?: 'user' | 'assistant'
    epoch?: string
    hidden?: boolean
    text?: string
    sequence?: number
    /** Its turn's own row, as that turn ended. */
    turn?: Partial<AgentJournalTurnLifecycle> & Pick<AgentJournalTurnLifecycle, 'state'>
    /** The sequence of the message that wrote this one's turn. */
    inTurnOf?: number
  } = {}
) {
  db.prepare(
    `INSERT OR IGNORE INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES(?,'workspace',?,1,1)`
  ).run(sessionId, epoch)
  const turnItemId = `${sessionId}-${inTurnOf ?? sequence}-turn`
  const write = (item: AgentJournalRenderItem) =>
    runJournalTransaction(db, () =>
      writeJournalDomainCurrentItem(db, { sessionId, epoch }, { item, hidden, ownerFence: 1 })
    )
  if (turn) {
    write({
      itemId: turnItemId,
      revision: 1,
      sequence,
      observedAt: sequence,
      body: { kind: 'turn', turnId: turnItemId, ...turn },
      turnScope: { kind: 'thread' }
    })
  }
  write({
    itemId: `${sessionId}-${sequence}`,
    revision: 1,
    sequence,
    sequenceIndex: 1,
    observedAt: sequence,
    body: {
      kind: 'message',
      role,
      blocks: [{ type: 'text', text }],
      ...(typedBy ? { typedBy } : {})
    },
    turnScope: turn || inTurnOf ? { kind: 'turn', turnItemId } : { kind: 'thread' }
  })
}

it('finds the chats the owner typed in, not a teammate, an agent, a brief or a history left behind', () => {
  wrote('host', { by: 'host' })
  wrote('phone', { by: 'device', deviceId: 'd1', own: true })
  wrote('old-phone', { by: 'device', deviceId: 'd1' })
  wrote('teammate', { by: 'device', deviceId: 'd2', own: false })
  wrote('agent', { by: 'agent' })
  wrote('brief', undefined)
  wrote('hidden', { by: 'host' }, { hidden: true })
  wrote('cleared', { by: 'host' }, { epoch: 'before' })
  db.prepare("UPDATE journal_chat_state SET epoch='now' WHERE session_id='cleared'").run()

  const all = 'host phone old-phone teammate agent brief hidden cleared unknown'.split(' ')
  expect(readJournalSqlDatabase(db, { kind: 'owner-typed-chats', sessionIds: all })).toEqual({
    kind: 'owner-typed-chats',
    sessionIds: ['host', 'phone', 'old-phone']
  })
})

it('finds the chats the owner opened by their first message, not by a later one', () => {
  wrote('his', { by: 'host' })
  wrote('his', undefined, { sequence: 2 })
  wrote('phone', { by: 'device', deviceId: 'd1' })
  wrote('teammate', { by: 'device', deviceId: 'd2', own: false })
  wrote('automation', undefined)
  wrote('automation', { by: 'host' }, { sequence: 2 })

  const all = ['his', 'phone', 'teammate', 'automation', 'unknown']
  expect(readJournalSqlDatabase(db, { kind: 'owner-opened-chats', sessionIds: all })).toEqual({
    kind: 'owner-opened-chats',
    sessionIds: ['his', 'phone']
  })
})

it("reads a chat's last answer whole, and none when its last message got no answer", () => {
  const long = `Ready.\n\n${'All the tickets match the report. '.repeat(100)}`.trim()
  wrote('ended', { by: 'host' })
  wrote('ended', undefined, { role: 'assistant', sequence: 2, text: 'Looking' })
  wrote('ended', undefined, { role: 'assistant', sequence: 3, text: long })
  wrote('unanswered', undefined, { role: 'assistant', text: long })
  wrote('unanswered', { by: 'host' }, { sequence: 2 })

  const sessionIds = ['ended', 'unanswered', 'unknown']
  expect(readJournalSqlDatabase(db, { kind: 'last-answers', sessionIds, open: [] })).toEqual({
    kind: 'last-answers',
    answers: [['ended', { text: long, at: 3 }]]
  })
})

it('an open chat keeps the answer of its last turn that ended well, over cut and failed ones', () => {
  const ends = {
    stopped: { state: 'interrupted', outcome: 'cancellation' },
    restarted: { state: 'interrupted' },
    lost: { state: 'unverifiable' },
    failed: { state: 'completed', outcome: 'failure' },
    answered: { state: 'completed', outcome: 'success' }
  } as const
  const assistant = { role: 'assistant' } as const
  for (const [id, turn] of Object.entries(ends)) {
    wrote(id, undefined, {
      ...assistant,
      text: 'Will check at 15:00',
      turn: { state: 'completed', outcome: 'success' }
    })
    wrote(id, undefined, { sequence: 2 })
    wrote(id, undefined, { ...assistant, sequence: 3, text: 'Looking', turn })
    wrote(id, undefined, { sequence: 4 })
  }
  const sessionIds = Object.keys(ends)
  const kept = { text: 'Will check at 15:00', at: 1 }
  expect(
    readJournalSqlDatabase(db, { kind: 'last-answers', sessionIds, open: sessionIds })
  ).toEqual({
    kind: 'last-answers',
    answers: [
      ['stopped', kept],
      ['restarted', kept],
      ['lost', kept],
      ['failed', kept],
      ['answered', { text: 'Looking', at: 3 }]
    ]
  })
})

it('a closed chat whose last turn was cut off tells the answer before it, one with no answer nothing', async () => {
  const assistant = { role: 'assistant' } as const
  const well = { state: 'completed', outcome: 'success' } as const
  wrote('cut', undefined, { ...assistant, text: 'Merged the fix.\n\nMore', turn: well })
  wrote('cut', { by: 'host' }, { sequence: 2 })
  wrote('cut', undefined, {
    ...assistant,
    sequence: 3,
    text: 'Looking',
    turn: { state: 'interrupted' }
  })
  wrote('silent', { by: 'host' })
  const read = async (ids: readonly string[], open: readonly string[]) =>
    new Map(readLastAnswers(db, ids, open))
  expect(await closedChatsDid(['cut', 'silent', 'unknown'], read)).toEqual({
    cut: 'Merged the fix.'
  })
})

it('a chat that closes in a message of its own still tells what that turn did', async () => {
  const assistant = { role: 'assistant' } as const
  const well = { state: 'completed', outcome: 'success' } as const
  const closing = 'Чат можно закрывать'
  wrote('apart', undefined, { ...assistant, text: 'Looking', turn: well })
  wrote('apart', undefined, { ...assistant, sequence: 2, text: 'Merged the fix.', inTurnOf: 1 })
  wrote('apart', undefined, { ...assistant, sequence: 3, text: closing, inTurnOf: 1 })
  wrote('other-turn', undefined, { ...assistant, text: 'An older answer', turn: well })
  wrote('other-turn', { by: 'host' }, { sequence: 2 })
  wrote('other-turn', undefined, { ...assistant, sequence: 3, text: closing, turn: well })

  const ids = ['apart', 'other-turn']
  const read = async (of: readonly string[], open: readonly string[]) =>
    new Map(readLastAnswers(db, of, open))
  expect(await closedChatsDid(ids, read)).toEqual({ apart: 'Merged the fix.' })
  // What the chat waits for is still read from its last words alone.
  expect(readLastAnswers(db, ids, ids).map(([, { text }]) => text)).toEqual([closing, closing])
})
