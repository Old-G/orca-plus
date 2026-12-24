import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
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

function message(id: number, text: string, typedBy?: unknown): void {
  const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text }], typedBy }
  item(`orca:${T + id}`, { kind: 'message', message_role: 'user' }, { observedAt: T + id, body })
}

function sent(id: number, facts: { provider?: string; steer?: string; state?: string } = {}): void {
  db.prepare(`INSERT INTO journal_submission_attempts(session_id,epoch,message_id,attempt_sequence,
      attempt_index,current,item_id,ordinal,submitted_at,fingerprint,dispatch_state,steer_turn_item_id,payload_json)
    VALUES('chat','e',?,1,0,1,?,?,?,'f',?,?,?)`).run(
    String(T + id),
    `orca:${T + id}`,
    id,
    T + id,
    facts.state ?? 'accepted',
    facts.steer ?? null,
    JSON.stringify({ providerItemId: facts.provider ?? null })
  )
}

function turn(
  id: string,
  userItemId: string,
  completedAt: number | null,
  state = 'completed'
): void {
  const outcome = state === 'completed' ? 'success' : null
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

const asks = (): JournalOwnerAsk[] => readOwnerAsks(db, T, []).chats[0]!.asks
const brief = () => asks().map((ask) => [ask.text, ask.state, ask.answerItemId])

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

it('says a refused message was not sent, once, and only until it is sent again', () => {
  card(1, 'go', 'returned', 2)
  message(1, 'go', HIS)
  sent(1, { state: 'rejected' })
  message(2, 'go', HIS)
  sent(2, { state: 'rejected' })
  expect(brief()).toEqual([['go', 'notSent', null]])

  message(3, 'go', HIS)
  sent(3, { provider: 'p3' })
  turn('his', 'p3', T + 9)
  expect(brief()).toEqual([['go', 'answered', 'his-words']])
})

it('answers a message he cut short with the answer to his next one', () => {
  message(1, 'wrong', HIS)
  sent(1, { provider: 'p1' })
  turn('cut', 'p1', T + 5, 'interrupted')
  expect(brief()).toEqual([['wrong', 'stopped', 'cut-words']])

  message(6, 'right', HIS)
  sent(6, { provider: 'p6' })
  turn('his', 'p6', T + 9)
  expect(brief()).toEqual([
    ['wrong', 'answered', 'his-words'],
    ['right', 'answered', 'his-words']
  ])
})

it('leaves out a teammate, and a chat that has not moved since it was read', () => {
  message(1, 'mine', { by: 'device', own: true })
  message(2, 'theirs', { by: 'device', own: false })
  const first = readOwnerAsks(db, T, [['deleted', 'v']])
  expect(first.chats.flatMap((chat) => chat.asks.map((ask) => ask.text))).toEqual(['mine'])
  expect(first.gone).toEqual(['deleted'])

  const known = first.chats.map((chat) => [chat.sessionId, chat.version] as const)
  expect(readOwnerAsks(db, T, known).chats).toEqual([])
  db.prepare('UPDATE journal_chat_state SET last_sequence=2').run()
  expect(readOwnerAsks(db, T, known).chats).toHaveLength(1)
})
