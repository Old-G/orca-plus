import { describe, expect, it } from 'vitest'
import type { OutgoingDraftCall } from './outgoing-action'
import {
  SLACK_MARKDOWN_BLOCK_MAX,
  isSlackOwnerPostable,
  slackFooterMrkdwn,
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

const FOOTER =
  '↳ via Claude · app › Lead › «W · export» · [DEV-1234](https://app.clickup.com/t/9/DEV-1234) · ref abc123 · w 1a2b3c4d'

describe('slack-owner-post: what Orca+ posts for an approved send', () => {
  it('puts the text in a markdown block and the footer, as Slack mrkdwn, in a context block', () => {
    const plan = slackOwnerPostPlan(
      call({ channel_id: 'C0ACME0001', thread_ts: '1792591322.829169', message: 'Ann, **ready**' }),
      'Ann, **ready**\n',
      FOOTER
    )
    expect(plan).toEqual({
      channel: 'C0ACME0001',
      threadTs: '1792591322.829169',
      text: 'Ann, **ready**',
      replyBroadcast: false,
      blocks: [
        { type: 'markdown', text: 'Ann, **ready**' },
        {
          type: 'context',
          elements: [
            {
              type: 'mrkdwn',
              text: '↳ via Claude · app › Lead › «W · export» · <https://app.clickup.com/t/9/DEV-1234|DEV-1234> · ref abc123 · w 1a2b3c4d'
            }
          ]
        }
      ]
    })
  })

  it('escapes Slack’s markup characters in the footer', () => {
    expect(slackFooterMrkdwn('↳ via Claude · «a <b> & c» · ref abc123')).toBe(
      '↳ via Claude · «a &lt;b&gt; &amp; c» · ref abc123'
    )
  })

  it('takes the thread the owner picked, and adds no footer the text already carries', () => {
    const plan = slackOwnerPostPlan(
      call({ channel_id: 'U0ANN00001', message: 'x' }),
      `Ann, see\n\n_${FOOTER}_`,
      FOOTER,
      '1792591322.829169'
    )
    expect(plan?.threadTs).toBe('1792591322.829169')
    expect(plan?.blocks).toHaveLength(1)
    expect(
      slackOwnerPostPlan(call({ channel_id: 'C0ACME0001', message: 'x' }), 'x', null)?.blocks
    ).toEqual([{ type: 'markdown', text: 'x' }])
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
