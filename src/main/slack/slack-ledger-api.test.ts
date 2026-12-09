import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSlackLedgerApi, slackSharedText } from './slack-ledger-api'

// Custom build (hq-ledger-context, owner 03.11).
describe('slackSharedText', () => {
  it('reads a forwarded message with its author and channel, and ignores link previews', () => {
    expect(
      slackSharedText({
        attachments: [
          {
            is_share: true,
            author_name: 'Bob',
            channel_name: 'acme-bugs',
            from_url: 'https://acme.slack.com/archives/C1/p1',
            text: 'order 146 opened 2 packages'
          },
          { title: 'A link preview', text: 'not a forward' }
        ]
      })
    ).toBe(
      '↪ Bob in #acme-bugs (https://acme.slack.com/archives/C1/p1): order 146 opened 2 packages'
    )
    expect(slackSharedText({})).toBe('')
  })
})

// Custom build (ship review 09.12): the router's recheck reads a thread to its end or not at all.
describe('threadComplete', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  const reply = (ts: string, text: string) => ({ ts, user: 'U1', text })
  /** Page n answers only the cursor `c<n>` (none for the first), so a dropped cursor fails the test. */
  const pages = (bodies: Record<string, unknown>[]) => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const cursor = new URLSearchParams(String(init?.body ?? '')).get('cursor')
      const page = cursor ? Number(cursor.slice(1)) : 0
      return new Response(JSON.stringify({ ok: true, ...bodies[page] }))
    })
    vi.stubGlobal('fetch', fetch)
    return createSlackLedgerApi(
      'xoxp-test',
      'U0',
      async () => 'Ann',
      async () => false
    )
  }

  it('follows the cursor and returns every page', async () => {
    const api = pages([
      { messages: [reply('1.0', 'Thanks')], response_metadata: { next_cursor: 'c1' } },
      { messages: [reply('2.0', 'About DEV-202')], response_metadata: { next_cursor: '' } }
    ])
    const read = await api.threadComplete?.('C1', '1.0', false)
    expect(read?.map((message) => message.text)).toEqual(['Thanks', 'About DEV-202'])
  })

  it('reports a thread longer than the pages it reads as incomplete', async () => {
    const api = pages(
      Array.from({ length: 6 }, (_, i) => ({
        messages: [reply(`${i}.0`, 'more')],
        response_metadata: { next_cursor: `c${i + 1}` }
      }))
    )
    expect(await api.threadComplete?.('C1', '0.0', false)).toBeNull()
  })

  it('reports has_more without a cursor as incomplete', async () => {
    const api = pages([{ messages: [reply('1.0', 'Thanks')], has_more: true }])
    expect(await api.threadComplete?.('C1', '1.0', false)).toBeNull()
  })
})
