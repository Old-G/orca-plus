import { describe, expect, it } from 'vitest'
import type { OutgoingDraftCall } from './outgoing-action'
import { findOutgoingTask, outgoingToPerson } from './outgoing-footer'

function call(service: string, operation: string, editField: string | null = 'message') {
  const value: OutgoingDraftCall = {
    agent: 'claude',
    toolName: 'mcp__claude_ai_Slack__slack_send_message',
    toolInput: {},
    toolUseId: null,
    sessionId: null,
    cwd: null,
    paneKey: null,
    agentSessionId: null,
    service,
    operation,
    editField
  }
  return value
}

describe('outgoing messages to people', () => {
  it('knows Slack messages and ClickUp comments', () => {
    expect(outgoingToPerson(call('Slack', 'send message'))).toBe(true)
    expect(outgoingToPerson(call('Slack', 'schedule message'))).toBe(true)
    expect(outgoingToPerson(call('Slack', 'send message draft'))).toBe(false)
    expect(outgoingToPerson(call('ClickUp', 'create comment', 'comment_text'))).toBe(true)
    expect(outgoingToPerson(call('git', 'force or delete push', null))).toBe(false)
    expect(outgoingToPerson(call('Zoho Desk', 'send reply'))).toBe(false)
  })

  it('finds a linked or named task, the link first', () => {
    expect(findOutgoingTask('see https://app.clickup.com/t/86c1x2y3z, DEV-1')).toEqual({
      id: '86c1x2y3z',
      url: 'https://app.clickup.com/t/86c1x2y3z',
      name: null
    })
    expect(findOutgoingTask(null, 'по DEV-18114 вопрос')).toEqual({
      id: 'DEV-18114',
      url: null,
      name: null
    })
    expect(findOutgoingTask('ISO-8601 и UTF-8')).toBeNull()
  })
})
