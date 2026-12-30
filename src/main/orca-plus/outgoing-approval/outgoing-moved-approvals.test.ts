import { describe, expect, it } from 'vitest'
import type { PulseDraft } from '../../../shared/pulse-types'
import { MovedApprovals } from './outgoing-moved-approvals'

function draft(toolName: string, toolInput: Record<string, unknown>, chat = 'chat-1'): PulseDraft {
  return {
    id: 'd2',
    kind: 'clickup-comment',
    target: null,
    title: null,
    body: '',
    project: null,
    personId: null,
    source: 'gate',
    sourceRef: null,
    fingerprint: null,
    status: 'pending',
    createdAt: 1,
    updatedAt: 1,
    call: {
      agent: 'claude',
      toolName,
      toolInput,
      toolUseId: null,
      sessionId: null,
      cwd: null,
      paneKey: null,
      agentSessionId: chat,
      service: '',
      operation: '',
      editField: null
    }
  }
}

const text = '[@Ann](#user_mention#1) the drafts are ready,\nplease look before Friday'
const COMMENT = 'mcp__claude_ai_ClickUp__clickup_create_comment'
const comment = (entity: string, chat?: string, tool = COMMENT) =>
  draft(tool, { entity_id: entity, comment_text: text }, chat)
const toTask = {
  agentSessionId: 'chat-1',
  to: 'clickup' as const,
  text,
  places: ['DEV-1', '86abc1234']
}

describe('MovedApprovals', () => {
  it('lets the moved call through once, from the same chat, by the tool the agent was told', () => {
    const moved = new MovedApprovals(() => 0)
    moved.add(toTask)
    expect(moved.take(comment('DEV-1', 'chat-2'))).toBe(false)
    expect(moved.take(comment('DEV-1', 'chat-1', 'mcp__other__clickup_create_comment'))).toBe(false)
    expect(moved.take(comment('DEV-1', 'chat-1', 'mcp__clickup__clickup_execute_operator'))).toBe(
      false
    )
    expect(moved.take(comment('86abc1234'))).toBe(true)
    expect(moved.take(comment('DEV-1'))).toBe(false)
  })

  it('never lets a scheduled Slack message through as the one to send now', () => {
    const moved = new MovedApprovals(() => 0)
    moved.add({ ...toTask, to: 'slack', places: ['U0ANNLEE1'] })
    const input = { channel_id: 'U0ANNLEE1', message: text }
    expect(moved.take(draft('mcp__slack__slack_schedule_message', input))).toBe(false)
    expect(moved.take(draft('mcp__slack__slack_send_message', input))).toBe(true)
  })

  it('forgets a move after ten minutes', () => {
    let now = 0
    const moved = new MovedApprovals(() => now)
    moved.add(toTask)
    now = 11 * 60_000
    expect(moved.take(comment('DEV-1'))).toBe(false)
  })
})
