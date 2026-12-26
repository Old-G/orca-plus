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
describe('threadTextsComplete', () => {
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
    // Why throwing lookups (ship review 09.12 r4): nothing may be looked up after Slack's reply.
    return createSlackLedgerApi(
      'xoxp-test',
      'U0',
      async () => {
        throw new Error('no name lookup in the recheck')
      },
      async () => {
        throw new Error('no bot lookup in the recheck')
      }
    )
  }

  it('returns a thread that fits one page', async () => {
    const api = pages([{ messages: [reply('1.0', 'Thanks'), reply('2.0', 'About DEV-202')] }])
    expect(await api.threadTextsComplete?.('C1', '1.0')).toEqual({
      texts: ['Thanks', 'About DEV-202'],
      marked: []
    })
  })

  it('reports a thread past one page as incomplete: its pages are no single snapshot', async () => {
    const api = pages([
      { messages: [reply('1.0', 'Thanks')], response_metadata: { next_cursor: 'c1' } },
      { messages: [reply('2.0', 'About DEV-202')] }
    ])
    expect(await api.threadTextsComplete?.('C1', '1.0')).toBeNull()
  })

  it('returns nothing when a marked message is not in the snapshot (ship review 09.12 r5)', async () => {
    const api = pages([{ messages: [reply('1.0', 'Thanks'), reply('2.0', 'About DEV-202')] }])
    expect(await api.threadTextsComplete?.('C1', '1.0', ['2.0', '1.0'])).toEqual({
      texts: ['Thanks', 'About DEV-202'],
      marked: ['About DEV-202', 'Thanks']
    })
    expect(await api.threadTextsComplete?.('C1', '1.0', ['2.0', '3.0'])).toBeNull()
  })

  it('reports has_more without a cursor as incomplete', async () => {
    const api = pages([{ messages: [reply('1.0', 'Thanks')], has_more: true }])
    expect(await api.threadTextsComplete?.('C1', '1.0')).toBeNull()
  })
})

// N1: a failed search used to pass for an empty one, and the reader moved on past what it held.
describe('withOwner when a search fails', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  const api = (down: (query: string) => boolean) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (down(new URLSearchParams(String(init?.body ?? '')).get('query') ?? '')) {
          throw new TypeError('fetch failed')
        }
        return new Response(JSON.stringify({ ok: true, messages: { matches: [] } }))
      })
    )
    return createSlackLedgerApi(
      'xoxp-test',
      'U0',
      async () => 'Ann',
      async () => false
    )
  }

  it('says which read was incomplete, and throws when nothing was read', async () => {
    const half = api((query) => query.startsWith('with:'))
    await expect(half.withOwner(Date.now())).resolves.toEqual([])
    expect(half.missed?.()).toBeInstanceOf(TypeError)
    const none = api(() => true)
    await expect(none.withOwner(Date.now())).rejects.toThrow('fetch failed')
    const whole = api(() => false)
    await whole.withOwner(Date.now())
    expect(whole.missed?.()).toBeNull()
  })
})
