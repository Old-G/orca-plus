import { describe, expect, it } from 'vitest'
import type { OutgoingDraftCall } from './outgoing-action'
import {
  SLACK_MARKDOWN_BLOCK_MAX,
  isSlackOwnerPostable,
  slackOwnerPostPlan
} from './outgoing-slack-owner-post'

function call(
  toolInput: Record<string, unknown>,
  toolName = 'mcp__claude_ai_Slack__slack_send_message'
): OutgoingDraftCall {
  return {
    agent: 'claude',
    toolName,
    toolInput,
    toolUseId: 't1',
    sessionId: 's1',
    cwd: '/Users/me/acme/app',
    paneKey: null,
    agentSessionId: 'chat-1',
    service: 'Slack',
    operation: 'send message',
    editField: 'message'
  }
}

describe('slack-owner-post: what Orca+ posts for an approved send', () => {
  it('puts the text alone in a markdown block', () => {
    const plan = slackOwnerPostPlan(
      call({ channel_id: 'C0ACME0001', thread_ts: '1792591322.829169', message: 'Ann, **ready**' }),
      'Ann, **ready**\n'
    )
    expect(plan).toEqual({
      channel: 'C0ACME0001',
      threadTs: '1792591322.829169',
      text: 'Ann, **ready**',
      replyBroadcast: false,
      blocks: [{ type: 'markdown', text: 'Ann, **ready**' }]
    })
  })

  it('takes the thread the owner picked', () => {
    const plan = slackOwnerPostPlan(
      call({ channel_id: 'U0ANN00001', message: 'x' }),
      'x',
      '1792591322.829169'
    )
    expect(plan?.threadTs).toBe('1792591322.829169')
  })

  it('leaves to the agent’s own call anything but a plain send it can carry', () => {
    expect(isSlackOwnerPostable(call({ channel_id: 'C0ACME0001', message: 'x' }))).toBe(true)
    expect(
      isSlackOwnerPostable(
        call(
          { channel_id: 'C0ACME0001', message: 'x', post_at: 1 },
          'mcp__claude_ai_Slack__slack_schedule_message'
        )
      )
    ).toBe(false)
    expect(
      isSlackOwnerPostable(
        call(
          { channel_id: 'C0ACME0001', message: 'x' },
          'mcp__claude_ai_Slack__slack_send_message_draft'
        )
      )
    ).toBe(false)
    expect(
      isSlackOwnerPostable(call({ channel_id: 'C0ACME0001', message: 'x', draft_id: 'd' }))
    ).toBe(false)
    expect(isSlackOwnerPostable(call({ channel_id: '#general', message: 'x' }))).toBe(false)
    expect(slackOwnerPostPlan(call({ channel_id: 'C0ACME0001', message: 'x' }), '  ', FOOTER)).toBe(
      null
    )
    expect(
      slackOwnerPostPlan(
        call({ channel_id: 'C0ACME0001', message: 'x' }),
        'x'.repeat(SLACK_MARKDOWN_BLOCK_MAX + 1),
        FOOTER
      )
    ).toBe(null)
  })
})
