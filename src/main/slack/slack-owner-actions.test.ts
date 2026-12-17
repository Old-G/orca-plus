import { describe, expect, it, vi } from 'vitest'

vi.mock('./slack-reader', () => ({
  withSlackReader: async (run: (token: string, owner: string) => Promise<unknown>) =>
    run('xoxp-test', 'U1')
}))

import { SlackApiError } from './slack-request'
import { slackOwnerAck, slackOwnerPost, slackOwnerSend } from './slack-owner-actions'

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

  it('reads a deleted message, channel or thread as gone, so its ✅ is never tried again', async () => {
    for (const code of ['message_not_found', 'channel_not_found', 'thread_not_found']) {
      const gone = vi.fn(async () => {
        throw new SlackApiError(code)
      })
      expect(await slackOwnerAck('C1', '2.0', gone)).toBe('gone')
    }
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

  // Custom build (slack-owner-post, owner 30.11).
  it('posts blocks with the text as the notification, and says where the message landed', async () => {
    const blocks = [
      { type: 'markdown', text: 'Ann, ready' },
      { type: 'context', elements: [{ type: 'mrkdwn', text: '↳ via Claude · ref abc123' }] }
    ]
    const request = vi.fn(async (_token: string, method: string) =>
      method === 'chat.postMessage'
        ? { ok: true, channel: 'C0ACME0001', ts: '1792707691.438009' }
        : { ok: true, permalink: 'https://acme.slack.com/archives/C0ACME0001/p1792707691438009' }
    )
    const sent = await slackOwnerSend(
      { channel: 'C0ACME0001', threadTs: '1792591322.829169', text: 'Ann, ready', blocks },
      request
    )
    expect(request).toHaveBeenNthCalledWith(1, 'xoxp-test', 'chat.postMessage', {
      channel: 'C0ACME0001',
      text: 'Ann, ready',
      blocks,
      thread_ts: '1792591322.829169'
    })
    expect(request).toHaveBeenNthCalledWith(2, 'xoxp-test', 'chat.getPermalink', {
      channel: 'C0ACME0001',
      message_ts: '1792707691.438009'
    })
    expect(sent).toEqual({
      result: 'done',
      posted: {
        channel: 'C0ACME0001',
        ts: '1792707691.438009',
        link: 'https://acme.slack.com/archives/C0ACME0001/p1792707691438009'
      }
    })
  })

  it('posts a DM by user id into the DM with that user; a lost permalink is no failure', async () => {
    const request = vi.fn(async (_token: string, method: string, args: Record<string, unknown>) => {
      if (method === 'conversations.list') {
        return {
          channels: [
            { id: 'D0BOB00001', user: 'U0BOB00001' },
            { id: 'D0ANN00002', user: 'U0ANN00001' }
          ]
        }
      }
      if (method === 'chat.postMessage') {
        return { ok: true, channel: args.channel, ts: '1792614868.867139' }
      }
      throw new SlackApiError('message_not_found')
    })
    const sent = await slackOwnerSend(
      { channel: 'U0ANN00001', threadTs: null, text: 'Hi' },
      request
    )
    expect(request).toHaveBeenCalledWith('xoxp-test', 'chat.postMessage', {
      channel: 'D0ANN00002',
      text: 'Hi'
    })
    expect(sent.posted).toEqual({ channel: 'D0ANN00002', ts: '1792614868.867139', link: null })
  })

  it('reads a refusal as a result and posts nothing more', async () => {
    const request = vi.fn(async () => {
      throw new SlackApiError('missing_scope')
    })
    expect(await slackOwnerSend({ channel: 'C1', threadTs: null, text: 'x' }, request)).toEqual({
      result: 'missing-scope',
      posted: null
    })
    const refused = vi.fn(async () => {
      throw new SlackApiError('channel_not_found')
    })
    expect(
      (await slackOwnerSend({ channel: 'C1', threadTs: null, text: 'x' }, refused)).result
    ).toBe('failed')
  })

  it('reads a post Slack never answered as unsure, not as failed', async () => {
    for (const error of [
      new DOMException('timed out', 'TimeoutError'),
      new SlackApiError('http_502')
    ]) {
      const lost = vi.fn(async () => {
        throw error
      })
      expect(await slackOwnerSend({ channel: 'C1', threadTs: null, text: 'x' }, lost)).toEqual({
        result: 'unsure',
        posted: null
      })
    }
  })
})
