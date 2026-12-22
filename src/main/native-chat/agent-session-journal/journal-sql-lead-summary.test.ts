import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTypedBy } from '../../../shared/agent-session/journal/agent-journal-typed-by'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { claudeNetworkContinuePrompt } from '../../claude-limit-guard/claude-network-stops'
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
  /** The turn ended without an answer. */
  silent?: true
}

const OWNER: AgentJournalTypedBy = { by: 'host' }
const REPORT = 'Orca+ · TURN REPORT · chat/w-t1\nTests are green.'
const SUMMARY = 'T1 идёт.\n\n---\n**LEAD · Checkout** · 14:20\n\n**В работе**\n- **T1** paid orders'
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
        observedAt: sequence,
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
      if (turn.answer === undefined && !turn.silent) {
        return
      }
      add(id, id, {
        kind: 'turn',
        turnId: id,
        state: 'completed',
        outcome: turn.outcome ?? 'success',
        userItemId: `u${index}`
      })
      if (turn.answer === undefined) {
        return
      }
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
      lead
    ).summary
  } finally {
    db.close()
  }
}

const asked: Turn = { ask: 'Как дела?', typedBy: OWNER, answer: 'T1 в работе, T2 на ревью.' }

it("an automatic turn does not replace the lead's summary", () => {
  const echoed = statusOf([asked, { ask: REPORT, answer: ECHO }, { ask: null, answer: 'Принято.' }])
  expect(echoed.leadSummary).toEqual({
    itemId: 'a0',
    text: asked.answer,
    newer: { text: 'Принято.', at: 8 }
  })
  // Notifications, reports to a parent lead and the CLI read this one.
  expect(echoed.lastAssistantMessage).toBe('Принято.')

  // The status block makes a summary of an automatic turn's answer too, a sub-lead's as well.
  for (const block of [
    SUMMARY,
    '**SUB-LEAD · Checkout › store** · 9:05',
    '**LEAD · Checkout · 14:20**'
  ]) {
    expect(
      statusOf([asked, { ask: REPORT, answer: block }, { ask: REPORT, answer: ECHO }]).leadSummary
        ?.itemId
    ).toBe('a1')
  }
  // A new turn that has said nothing yet leaves the summary where it is.
  expect(statusOf([asked, { ask: REPORT }]).leadSummary).toEqual({
    itemId: 'a0',
    text: asked.answer
  })
  // The owner's own turn said nothing: the report's answer after it is not the owner's.
  const silent: Turn = { ask: 'Дальше', typedBy: OWNER, silent: true, outcome: 'failure' }
  expect(statusOf([asked, silent, { ask: REPORT, answer: ECHO }]).leadSummary).toMatchObject({
    itemId: 'a0',
    newer: { text: ECHO }
  })
  // A dropped connection goes on with the turn it cut: a report's stays automatic, the owner's stays theirs.
  const retry: Turn = { ask: claudeNetworkContinuePrompt(1), answer: 'Готово.' }
  expect(
    statusOf([asked, { ask: REPORT, silent: true, outcome: 'failure' }, retry]).leadSummary?.itemId
  ).toBe('a0')
  expect(statusOf([asked, silent, retry, { ask: REPORT, answer: ECHO }]).leadSummary?.itemId).toBe(
    'a2'
  )
  const cut: Turn = { ...silent, silent: undefined, answer: 'Смотрю.' }
  expect(statusOf([asked, cut, retry, { ask: REPORT, answer: ECHO }]).leadSummary?.itemId).toBe(
    'a2'
  )
  // Only a lead's chat has one, and only while something is newer.
  expect(statusOf([asked, { ask: REPORT, answer: ECHO }], false).leadSummary).toBeUndefined()
  expect(statusOf([asked]).leadSummary).toBeUndefined()
})

it("a lead's question to the owner replaces the summary", () => {
  const question = 'Влить T1 сейчас или подождать?'
  // Without the block it stands right under the summary; with the block it is the summary.
  expect(statusOf([asked, { ask: REPORT, answer: question }]).leadSummary).toMatchObject({
    itemId: 'a0',
    newer: { text: question }
  })
  const withBlock = statusOf([asked, { ask: REPORT, answer: `${question}\n\n${SUMMARY}` }])
  expect(withBlock.leadSummary).toBeUndefined()
  expect(withBlock.lastAssistantMessage).toContain(question)
})

it("the newest answer is always on the lead's card", () => {
  const held = 'Orca+ · 2 messages to this Lead, held while it worked'
  const turns: Turn[] = [
    { ask: 'LEAD · Checkout', answer: 'Начал.' },
    { ask: REPORT, answer: ECHO },
    { ask: REPORT, answer: SUMMARY },
    { ask: null, answer: 'BLOCKED: T1 ждёт доступ.' },
    { ask: 'Это тот же замер', typedBy: OWNER, answer: 'Да, тот же.' },
    { ask: REPORT, answer: 'T1 упал на сборке.', outcome: 'failure' },
    { ask: `${held}\n\n${REPORT}\n\nOrca+ · a message from thread HQ+\nА это?`, answer: 'Это T2.' },
    { ask: REPORT, answer: 'T2 влит.' }
  ]
  const shown = turns.map((turn, index) => {
    const { leadSummary, lastAssistantMessage } = statusOf(turns.slice(0, index + 1))
    expect(leadSummary ? leadSummary.newer?.text : lastAssistantMessage).toBe(
      turn.answer?.replace(/\s+/g, ' ')
    )
    return leadSummary?.itemId ?? 'newest'
  })
  expect(shown).toEqual(['newest', 'a0', 'newest', 'a2', 'newest', 'a4', 'newest', 'a6'])

  // Too far back to look: the newest answer alone, as before.
  const far = Array.from({ length: 120 }, (): Turn => ({ ask: REPORT, answer: ECHO }))
  expect(statusOf([asked, ...far])).toMatchObject({ lastAssistantMessage: ECHO })
  expect(statusOf([asked, ...far]).leadSummary).toBeUndefined()
})
