import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTypedBy } from '../../../shared/agent-session/journal/agent-journal-typed-by'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './database/journal-domain-schema-001'
import { journalItemStatusMetadata } from './items/journal-item-status-metadata'
import { JournalSqlScope } from './chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from './status/journal-sql-status-context'
import { readJournalSqlStatusState } from './status/journal-sql-status-state'

type Turn = {
  /** null: a turn nobody's message opened, such as an alarm. */
  ask: string | null
  typedBy?: AgentJournalTypedBy
  /** Undefined while the turn has said nothing yet. */
  answer?: string
  outcome?: 'success' | 'failure'
}

const OWNER: AgentJournalTypedBy = { by: 'host' }
const REPORT = 'Orca+ · TURN REPORT · chat/w-t1\nTests are green.'
const SUMMARY = '**LEAD · Checkout**\n- T1 paid orders: in work\n- T2 refunds: in review'
const ECHO = 'Это тот же замер по T1, нового нет.'

function statusOf(turns: Turn[], lead = true) {
  const db = new Database(':memory:')
  try {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    const insert = db.prepare(`INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      root, kind, message_role, command_entry, lifecycle_state, assistant_prose, turn_scope_kind,
      prompt, turn_id, turn_item_id, wire_version, payload_json
    ) VALUES('chat','epoch',?,?,1,?,0,1,1,?,?,?,?,?,?,?,?,?,?,?)`)
    let sequence = 0
    const add = (itemId: string, turnItemId: string | null, body: AgentJournalItemBody): void => {
      sequence += 1
      const item: AgentJournalRenderItem = {
        itemId,
        sequence,
        revision: 1,
        observedAt: 0,
        body,
        turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' }
      }
      insert.run(
        itemId,
        sequence,
        sequence,
        body.kind,
        ...journalItemStatusMetadata(item),
        body.kind === 'message' && body.role === 'user' ? 1 : 0,
        body.kind === 'turn' ? body.turnId : null,
        turnItemId,
        AGENT_SESSION_ITEM_WIRE_VERSION,
        JSON.stringify(item)
      )
    }
    turns.forEach((turn, index) => {
      const id = `t${index}`
      if (turn.ask !== null) {
        add(`u${index}`, null, {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: turn.ask }],
          ...(turn.typedBy ? { typedBy: turn.typedBy } : {})
        })
      }
      if (turn.answer === undefined) {
        return
      }
      add(id, id, {
        kind: 'turn',
        turnId: id,
        state: 'completed',
        outcome: turn.outcome ?? 'success',
        userItemId: `u${index}`
      })
      add(`a${index}`, id, {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: turn.answer }]
      })
    })
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',?,1)`).run(sequence)
    return readJournalSqlStatusState(
      new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
      undefined,
      undefined,
      false,
      lead ? { ownerNames: ['Ann'] } : undefined
    ).summary
  } finally {
    db.close()
  }
}

const asked: Turn = { ask: 'Как дела?', typedBy: OWNER, answer: SUMMARY }

it("an automatic turn does not replace the lead's summary", () => {
  const echoed = statusOf([asked, { ask: REPORT, answer: ECHO }, { ask: null, answer: ECHO }])
  expect(echoed.leadSummary?.itemId).toBe('a0')
  expect(echoed.leadSummary?.text).toContain('LEAD · Checkout')
  // Other readers (reports to a parent lead, notifications) still get the newest answer.
  expect(echoed.lastAssistantMessage).toBe(ECHO)

  // A report the lead has not answered yet clears the preview, never the summary.
  expect(statusOf([asked, { ask: REPORT }]).leadSummary?.itemId).toBe('a0')
  // The summary itself may come from an automatic turn.
  expect(
    statusOf([
      { ask: 'Начни', typedBy: OWNER, answer: 'Начал.' },
      { ask: REPORT, answer: SUMMARY },
      { ask: REPORT, answer: ECHO }
    ]).leadSummary?.itemId
  ).toBe('a1')

  expect(statusOf([asked, { ask: REPORT, answer: ECHO }], false).leadSummary).toBeUndefined()
})

it("a lead's question to the owner replaces the summary", () => {
  const news = [
    'Влить T1 сейчас или подождать?',
    'BLOCKED: T1 ждёт доступ.',
    'Жду Ann.',
    'T1 упал на сборке.',
    'Сейчас будет рестарт приложения.',
    'T1 влит.',
    'T1 не прошёл ревью.',
    'T3 взят в работу.',
    'Не закрывай: жду T1',
    '**LEAD · Checkout**\n- T1: на ревью'
  ]
  for (const answer of news) {
    expect([answer, statusOf([asked, { ask: REPORT, answer }]).leadSummary]).toEqual([
      answer,
      undefined
    ])
  }
})

it('an answer to the owner, a failed turn and a mixed delivery show the newest answer', () => {
  const short = 'Да, это тот же замер.'
  const held = 'Orca+ · 2 messages to this Lead, held while it worked'
  for (const turn of [
    { ask: 'Это тот же замер', typedBy: OWNER, answer: short },
    { ask: REPORT, typedBy: OWNER, answer: short },
    { ask: 'Orca+ · a message from thread HQ+\nЭто он', answer: short },
    { ask: `${held}\n\n${REPORT}\n\nOrca+ · the owner answered\nДа`, answer: short },
    { ask: REPORT, answer: short, outcome: 'failure' },
    { ask: 'Ещё вопрос', typedBy: OWNER }
  ] satisfies Turn[]) {
    expect([turn.ask, statusOf([asked, turn]).leadSummary]).toEqual([turn.ask, undefined])
  }
})
