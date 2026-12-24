import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalTypedBy } from '../../../shared/agent-session/journal/agent-journal-typed-by'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import { combinedQueueBody } from './queued-messages/journal-domain-queue-batch-body'
import { readOwnerAsks, type JournalOwnerAsk } from './journal-owner-asks'

const T = 1_798_000_000_000
const HIS = { by: 'host' }
let db: Database.Database
let sequence = 0

beforeEach(() => {
  sequence = 0
  db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,last_activity_at)
      VALUES('chat','w','e',1,1,?)`
  ).run(T)
})
afterEach(() => db.close())

function item(itemId: string, columns: Record<string, unknown>, payload: unknown): void {
  sequence += 1
  const row: Record<string, unknown> = {
    session_id: 'chat',
    epoch: 'e',
    item_id: itemId,
    ordinal: sequence,
    revision: 1,
    sequence,
    sequence_index: 0,
    owner_fence: 1,
    payload_json: JSON.stringify(payload),
    ...columns
  }
  const names = Object.keys(row)
  db.prepare(
    `INSERT INTO journal_items(${names.join(',')}) VALUES(${names.map(() => '?').join(',')})`
  ).run(...(Object.values(row) as string[]))
}

/** The records carry no words; the tests name them by theirs. */
const texts = new Map<string, string>()
const textOf = (ask: JournalOwnerAsk) => texts.get(ask.askId.replace(/^orca:/, ''))

function message(id: number, text: string, typedBy?: unknown): void {
  texts.set(String(T + id), text)
  const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text }], typedBy }
  item(`orca:${T + id}`, { kind: 'message', message_role: 'user' }, { observedAt: T + id, body })
}

function sent(
  id: number,
  facts: { provider?: string; steer?: string; state?: string; card?: string } = {}
): void {
  db.prepare(`INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,
      attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,steer_turn_item_id,payload_json)
    VALUES('chat','e',?,1,0,1,?,?,?,?,?,?,?)`).run(
    String(T + id),
    `orca:${T + id}`,
    id,
    T + id,
    'the same words',
    facts.state ?? 'accepted',
    facts.steer ?? null,
    JSON.stringify({ providerItemId: facts.provider ?? null, queuedMessageId: facts.card })
  )
}

function turn(
  id: string,
  userItemId: string,
  completedAt: number | null,
  state = 'completed',
  outcome: string | null = state === 'completed' ? 'success' : null
): void {
  const body = { kind: 'turn', state, outcome, userItemId, completedAt }
  item(id, { kind: 'turn', turn_marker: 1 }, { body })
  if (completedAt !== null) {
    item(
      `${id}-words`,
      { kind: 'message', message_role: 'assistant', assistant_prose: 1, turn_item_id: id },
      { body: { kind: 'message', role: 'assistant' } }
    )
  }
}

function card(id: number, text: string, state: string, consumedAs?: number): void {
  texts.set(String(T + id), text)
  db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,state,position,payload_json)
    VALUES('chat','e',?,1,?,?,?)`).run(
    String(T + id),
    state,
    id,
    JSON.stringify({
      body: { blocks: [{ type: 'text', text }], typedBy: HIS },
      consumedAs: consumedAs === undefined ? null : String(T + consumedAs)
    })
  )
}

const asks = (): JournalOwnerAsk[] => readOwnerAsks(db, T, [], []).chats[0]!.asks
const brief = () => asks().map((ask) => [textOf(ask), ask.state, ask.answerItemId])

it("answers a message with the turn it started, not with the turn an agent's message started", () => {
  message(1, 'first', HIS)
  sent(1, { provider: 'p1' })
  message(2, 'report from a worker')
  sent(2, { provider: 'p2' })
  turn('by-agent', 'p2', T + 50)
  expect(brief()).toEqual([['first', 'lost', null]])

  turn('his', 'p1', null)
  expect(brief()).toEqual([['first', 'waiting', null]])
  db.prepare("DELETE FROM journal_items WHERE item_id='his'").run()

  turn('his', 'p1', T + 60)
  expect(brief()).toEqual([['first', 'answered', 'his-words']])
  expect(asks()[0]).toMatchObject({ itemId: `orca:${T + 1}`, answeredAt: T + 60 })
})

it('keeps one record per message when the queue sends several as one', () => {
  card(1, 'one', 'dispatched', 3)
  card(2, 'two', 'dispatched', 3)
  message(3, 'one two')
  sent(3, { steer: 'running' })
  card(4, 'three', 'waiting')
  card(5, 'taken back', 'withdrawn')
  turn('running', 'other', T + 90)

  expect(brief()).toEqual([
    ['one', 'answered', 'running-words'],
    ['two', 'answered', 'running-words'],
    ['three', 'waiting', null]
  ])
  expect(asks().map((ask) => ask.askId)).toEqual([1, 2, 4].map((id) => String(T + id)))
})

it('says a refused card was not sent, once, and only until it is sent again', () => {
  card(1, 'go', 'returned')
  message(1, 'go', HIS)
  sent(1, { state: 'rejected' })
  message(2, 'go', HIS)
  sent(2, { state: 'rejected', card: String(T + 1) })
  expect(brief()).toEqual([['go', 'notSent', null]])

  db.prepare('DELETE FROM journal_queue_cards').run()
  card(1, 'go', 'dispatched', 3)
  message(3, 'go')
  sent(3, { provider: 'p3', card: String(T + 1) })
  turn('his', 'p3', T + 9)
  expect(brief()).toEqual([['go', 'answered', 'his-words']])
})

it('counts messages sent together and refused once each, not once more as one', () => {
  card(1, 'one', 'returned')
  card(2, 'two', 'returned')
  message(3, 'one two', HIS)
  sent(3, { state: 'rejected', card: `queue-batch:${T + 3}` })
  expect(brief()).toEqual([
    ['one', 'notSent', null],
    ['two', 'notSent', null]
  ])
})

it('keeps a refused message when he writes the same words again', () => {
  message(1, 'go', HIS)
  sent(1, { state: 'rejected' })
  message(2, 'go', HIS)
  sent(2, { provider: 'p2' })
  turn('his', 'p2', T + 9)
  expect(brief()).toEqual([
    ['go', 'notSent', null],
    ['go', 'answered', 'his-words']
  ])
})

it.each([
  ['broke off by itself', null],
  ['was stopped by him', 'cancellation'],
  ['gave way to his next message', 'superseded']
])('leaves a message stopped when its turn %s', (_how, outcome) => {
  message(1, 'one thing', HIS)
  sent(1, { provider: 'p1' })
  turn('broke', 'p1', T + 5, 'interrupted', outcome)
  message(6, 'another', HIS)
  sent(6, { provider: 'p6' })
  turn('his', 'p6', T + 9)
  expect(brief()).toEqual([
    ['one thing', 'stopped', 'broke-words'],
    ['another', 'answered', 'his-words']
  ])
})

it('takes the unsigned message a chat was opened with only when he opened it', () => {
  message(1, 'opening')
  sent(1, { provider: 'p1' })
  turn('first', 'p1', T + 5)
  message(6, 'unsigned later')
  const before = readOwnerAsks(db, T, [], [])
  expect(before.chats[0]!.asks).toEqual([])

  const known = before.chats.map((chat) => [chat.sessionId, chat.version] as const)
  const asks = readOwnerAsks(db, T, known, ['chat']).chats[0]!.asks
  expect(asks.map((ask) => [textOf(ask), ask.state, ask.answerItemId])).toEqual([
    ['opening', 'answered', 'first-words']
  ])
})

it('signs messages sent together as his only when each of them is', () => {
  const body = (typedBy?: AgentJournalTypedBy) => ({
    body: {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'x' }],
      ...(typedBy ? { typedBy } : {})
    }
  })
  const his = body({ by: 'host' })
  const hisPhone = body({ by: 'device', deviceId: 'phone', own: true })
  expect(combinedQueueBody([his, hisPhone]).typedBy).toEqual({ by: 'host' })
  expect(combinedQueueBody([his, body()]).typedBy).toBeUndefined()
  expect(combinedQueueBody([his, body({ by: 'agent' })]).typedBy).toEqual({ by: 'agent' })
})

it('leaves out a teammate, and a chat that has not moved since it was read', () => {
  message(1, 'mine', { by: 'device', own: true })
  message(2, 'theirs', { by: 'device', own: false })
  const first = readOwnerAsks(db, T, [['deleted', 'v']], [])
  expect(first.chats.flatMap((chat) => chat.asks.map((ask) => textOf(ask)))).toEqual(['mine'])
  expect(first.gone).toEqual(['deleted'])

  const known = first.chats.map((chat) => [chat.sessionId, chat.version] as const)
  expect(readOwnerAsks(db, T, known, []).chats).toEqual([])
  db.prepare('UPDATE journal_chat_state SET last_sequence=2').run()
  expect(readOwnerAsks(db, T, known, []).chats).toHaveLength(1)
})
