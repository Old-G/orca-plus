import { describe, expect, it, vi } from 'vitest'

vi.mock('./slack-reader', () => ({
  withSlackReader: async (run: (token: string, owner: string) => Promise<unknown>) =>
    run('xoxp-test', 'U1')
}))

import { SlackApiError } from './slack-request'
import { slackOwnerAck, slackOwnerPost } from './slack-owner-actions'

describe('router feedback: Slack as the owner', () => {
  it('puts ✅ with reactions.add', async () => {
    const request = vi.fn(async () => ({}))
    expect(await slackOwnerAck('C1', '2.0', request)).toBe('done')
    expect(request).toHaveBeenCalledWith('xoxp-test', 'reactions.add', {
      channel: 'C1',
      timestamp: '2.0',
      name: 'white_check_mark'
    })
  })

  it('reads a token without the new scopes, or an ✅ already there, as a result', async () => {
    const missing = vi.fn(async () => {
      throw new SlackApiError('missing_scope')
    })
    expect(await slackOwnerAck('C1', '2.0', missing)).toBe('missing-scope')
    const already = vi.fn(async () => {
      throw new SlackApiError('already_reacted')
    })
    expect(await slackOwnerAck('C1', '2.0', already)).toBe('already')
  })

  it('posts into the thread', async () => {
    const request = vi.fn(async () => ({}))
    await slackOwnerPost({ channel: 'C1', threadTs: '1.0', text: 'Спасибо!' }, request)
    expect(request).toHaveBeenCalledWith('xoxp-test', 'chat.postMessage', {
      channel: 'C1',
      text: 'Спасибо!',
      thread_ts: '1.0'
    })
  })
})
