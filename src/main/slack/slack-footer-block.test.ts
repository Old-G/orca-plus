import { describe, expect, it } from 'vitest'
import { parseHqCrumbs } from '../../shared/hq-router-crumb'
import { slackFooterBlockText, withSlackFooterBlock } from './slack-footer-block'

// Custom build (slack-owner-post, owner 30.11).
const message = {
  text: 'Ann, the export is ready',
  blocks: [
    { type: 'rich_text', elements: [] },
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
}

describe('slack-footer-block: the footer Orca+ posts under the text', () => {
  it('reads the footer line from the context block, links as Slack text reads them', () => {
    expect(slackFooterBlockText(message)).toBe(
      '↳ via Claude · app › Lead › «W · export» · DEV-1234 (https://app.clickup.com/t/9/DEV-1234) · ref abc123 · w 1a2b3c4d'
    )
  })

  it('adds it after the text once, and the router reads the breadcrumb from it', () => {
    const text = withSlackFooterBlock(message.text, message)
    expect(withSlackFooterBlock(text, message)).toBe(text)
    expect(parseHqCrumbs(text)).toMatchObject([
      {
        ref: 'abc123',
        workId: '1a2b3c4d',
        chatTitle: 'W · export',
        task: 'DEV-1234',
        project: 'app'
      }
    ])
  })

  it('leaves alone a message without our footer, and other apps’ context blocks', () => {
    expect(withSlackFooterBlock('hi', { text: 'hi' })).toBe('hi')
    expect(
      withSlackFooterBlock('alert', {
        blocks: [{ type: 'context', elements: [{ type: 'mrkdwn', text: 'Posted by a bot' }] }]
      })
    ).toBe('alert')
  })
})
