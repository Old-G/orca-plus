import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  acquired,
  claudeFrame,
  fakeClaude,
  type FakeConnection
} from '../../claude/structured/claude-structured-session-test-support'
import type { StructuredAgentSessionDispatchInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import { OutgoingApprovalGate } from '../outgoing-approval/outgoing-approval-gate'
import { PulseDb } from '../pulse/pulse-db'
import { bindChatsAtCard, readAtNextStep } from './message-at-next-step'

// Custom build (message-into-turn, owner 31.12): asked of the frames Orca writes to Claude. `priority: 'now'`
// and a `background_tasks` request cut the running step; without them Claude reads the message after it.

const CHAT = 'session-1'
const LETTER = 'Orca+ \u00b7 a message from thread chat/ann:\nThe build is green'
const TYPED = 'use the other branch'

const claudes: ReturnType<typeof fakeClaude>[] = []
const stores: PulseDb[] = []
afterEach(() => {
  bindChatsAtCard(() => false)
  claudes.splice(0).forEach((claude) => claude.dispose())
  stores.splice(0).forEach((db) => db.close())
})

const said = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

/** Claude in a turn, one command running; answers what a message of this text did to it. */
async function atWork() {
  const claude = fakeClaude()
  claudes.push(claude)
  const adapter = await acquired(claude)
  const connection = claude.connections[0] as FakeConnection
  const send = (id: string, body: AgentJournalMessageItem) =>
    adapter.dispatch({ sessionId: CHAT, clientMessageId: id, body, fence: 7 })
  await send('first', said('run the build'))
  claudeFrame(connection, {
    type: 'system',
    subtype: 'task_started',
    task_id: 'task-1',
    tool_use_id: 'toolu_build',
    description: 'the build',
    task_type: 'local_bash',
    uuid: 'task-start-1'
  })
  return async (body: AgentJournalMessageItem) => {
    const before = connection.sent.length
    expect(await send(`next-${before}`, body)).toMatchObject({ state: 'admitted' })
    expect(connection.sent).toHaveLength(before + 1)
    return {
      cut: connection.sent.at(-1)?.priority === 'now',
      movedAside: connection.calls.filter(({ subtype }) => subtype === 'background_tasks').length
    }
  }
}

/** A real gate that holds a Slack message of the chat for the owner. */
function cardOf(chat: string) {
  const db = new PulseDb(':memory:')
  stores.push(db)
  const gate = new OutgoingApprovalGate({ db: () => db })
  const reply = gate.submit({
    hook: {
      session_id: 'claude-session',
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      tool_name: 'mcp__claude_ai_Slack__slack_send_message',
      tool_input: { channel_id: 'D1', message: 'Hi Ann' },
      tool_use_id: 'toolu_slack'
    },
    agent: 'claude',
    paneKey: null,
    agentSessionId: chat
  })
  if (reply.state !== 'pending') {
    throw new Error(`the call was not held: ${reply.state}`)
  }
  bindChatsAtCard((sessionId) => gate.holdsChat(sessionId))
  return { decide: () => gate.decide(reply.id, 'approved') }
}

describe('a message to Claude at work', () => {
  it('a letter Orca+ hands over is read after the running step, which goes on', async () => {
    const tell = await atWork()
    expect(await tell(said(LETTER))).toEqual({ cut: false, movedAside: 0 })
  })

  it("a person's own words still cut the step, as in Orca", async () => {
    const tell = await atWork()
    expect(await tell(said(TYPED))).toEqual({ cut: true, movedAside: 1 })
  })

  it('no message cuts a step held by an Approve card, and the next one after the answer does', async () => {
    const card = cardOf(CHAT)
    const tell = await atWork()
    expect(await tell(said(TYPED))).toEqual({ cut: false, movedAside: 0 })
    card.decide()
    expect(await tell(said(TYPED))).toMatchObject({ cut: true })
  })

  it("another chat's card holds nothing here", async () => {
    cardOf('session-2')
    const tell = await atWork()
    expect(await tell(said(TYPED))).toMatchObject({ cut: true })
  })
})

describe('readAtNextStep', () => {
  const message = (input: Partial<StructuredAgentSessionDispatchInput>) =>
    readAtNextStep({ sessionId: CHAT, body: said(LETTER), ...input })

  it('knows a letter behind the context Orca puts ahead of it', () => {
    const ahead = { type: 'text' as const, text: 'What happened while you worked.' }
    const merged = `${ahead.text}\n\n`
    expect(
      message({
        body: { ...said(LETTER), blocks: [ahead, ...said(LETTER).blocks] },
        prependedContext: { blocks: 1 }
      })
    ).toBe(true)
    expect(
      message({
        body: said(merged + LETTER),
        prependedContext: { textChars: merged.length }
      })
    ).toBe(true)
    expect(
      message({ body: said(merged + TYPED), prependedContext: { textChars: merged.length } })
    ).toBe(false)
  })

  it('does not cut the step when the cards cannot be read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    bindChatsAtCard(() => {
      throw new Error('database is closed')
    })
    expect(message({ body: said(TYPED) })).toBe(true)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})
