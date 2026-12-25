import { describe, expect, it, vi } from 'vitest'
import type * as SlackRequestModule from './slack-request'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('./slack-request', async (importOriginal) => ({
  ...(await importOriginal<typeof SlackRequestModule>()),
  slackRequest: requestMock
}))

import {
  createSlackIntakeApi,
  createSlackReadApi,
  createSlackReaderCache,
  slackMessageUrl,
  slackTextLinks
} from './slack-reader-api'
import { hqIntakeKey } from '../../shared/hq-slack-intake'
import { setSlackVoiceBook } from './slack-voice-book'

it('keeps file names separate from the original words without changing the answer read', async () => {
  requestMock.mockResolvedValueOnce({
    messages: [
      {
        user: 'UANN',
        ts: '1800000000.000010',
        subtype: 'file_share',
        text: 'Ready',
        files: [{ name: 'report.csv' }]
      }
    ]
  })
  const reader = createSlackReadApi('test', 'UOWNER', createSlackReaderCache())
  expect(await reader.history('DANN001', '0')).toMatchObject([
    { text: 'Ready [file: report.csv]', fileShare: { text: 'Ready', files: ['report.csv'] } }
  ])
})

describe('createSlackIntakeApi', () => {
  it('reads only messages the owner marked with 👾, with links, files and permalink', async () => {
    requestMock.mockResolvedValueOnce({
      ok: true,
      items: [
        {
          type: 'message',
          channel: 'D0AAAAAAAAA',
          message: {
            ts: '1792600000.000100',
            user: 'U1',
            text: 'Вот роуты <https://claude.ai/artifact/abc|claude.ai/artifact/abc>',
            permalink: 'https://x.slack.com/archives/D0AAAAAAAAA/p1792600000000100',
            files: [{ name: 'routes.md' }],
            reactions: [{ name: 'space_invader', users: ['UOWNER'] }]
          }
        },
        {
          type: 'message',
          channel: 'C0AAAAAAAAA',
          message: {
            ts: '1792600001.000100',
            user: 'U2',
            text: 'someone else marked this',
            reactions: [{ name: 'space_invader', users: ['U3'] }]
          }
        },
        {
          type: 'message',
          channel: 'C0AAAAAAAAA',
          message: {
            ts: '1792600002.000100',
            user: 'U2',
            text: 'agreed',
            reactions: [{ name: 'heavy_plus_sign', users: ['UOWNER'] }]
          }
        }
      ]
    })
    const api = createSlackIntakeApi('xoxp-1', 'UOWNER', async (id) => `name-${id}`)
    expect(await api.marked()).toEqual({
      complete: true,
      held: [],
      toEnd: true,
      drafts: [
        {
          channel: 'D0AAAAAAAAA',
          ts: '1792600000.000100',
          threadTs: null,
          author: 'name-U1',
          authorSlackId: 'U1',
          venue: 'dm',
          text: 'Вот роуты claude.ai/artifact/abc (https://claude.ai/artifact/abc)',
          links: ['https://claude.ai/artifact/abc'],
          files: ['routes.md'],
          permalink: 'https://x.slack.com/archives/D0AAAAAAAAA/p1792600000000100',
          at: 1_792_600_000_000
        }
      ]
    })
    expect(requestMock).toHaveBeenCalledWith('xoxp-1', 'reactions.list', { full: true, limit: 100 })
  })

  it('28.11: a 🆕 (named by the settings) marks new work; 👾 on the same message loses to it', async () => {
    const items = [
      { ts: '1792600010.000100', reactions: [{ name: 'new', users: ['UOWNER'] }] },
      {
        ts: '1792600011.000100',
        reactions: [
          { name: 'space_invader', users: ['UOWNER'] },
          { name: 'new', users: ['UOWNER'] }
        ]
      },
      { ts: '1792600012.000100', reactions: [{ name: 'space_invader', users: ['UOWNER'] }] },
      { ts: '1792600013.000100', reactions: [{ name: 'new', users: ['U3'] }] }
    ].map((message) => ({
      type: 'message',
      channel: 'C0AAAAAAAAA',
      message: { ...message, user: 'U2', text: 'x' }
    }))
    requestMock.mockReset()
    requestMock.mockResolvedValue({ ok: true, items })
    const on = createSlackIntakeApi(
      'xoxp-1',
      'UOWNER',
      async (id) => id,
      async () => false,
      'new'
    )
    expect((await on.marked()).drafts.map((d) => [d.ts, d.newMark === true])).toEqual([
      ['1792600010.000100', true],
      ['1792600011.000100', true],
      ['1792600012.000100', false]
    ])
    const off = createSlackIntakeApi(
      'xoxp-1',
      'UOWNER',
      async (id) => id,
      async () => false,
      null
    )
    expect((await off.marked()).drafts.map((d) => d.ts)).toEqual([
      '1792600011.000100',
      '1792600012.000100'
    ])
    requestMock.mockReset()
  })

  it('a marked meeting summary carries the owner’s tasks from its whole text, past the cut (S28)', async () => {
    requestMock.mockReset()
    requestMock.mockResolvedValue({
      ok: true,
      items: [
        {
          type: 'message',
          channel: 'C0AAAAAAAAA',
          message: {
            ts: '1792600010.000100',
            user: 'U2',
            text: `Meeting notes\n${'x'.repeat(4000)}\nAction items:\n- Ann - the export`,
            reactions: [{ name: 'space_invader', users: ['UOWNER'] }]
          }
        }
      ]
    })
    const api = createSlackIntakeApi(
      'xoxp-1',
      'UOWNER',
      async (id) => id,
      async () => false,
      null,
      undefined,
      undefined,
      ['Ann']
    )
    const [draft] = (await api.marked()).drafts
    expect(draft.text).not.toContain('the export')
    expect(draft.ownerTasks).toEqual(['Ann - the export'])
  })

  it('quick: one short page of the newest reactions (router v2 T7)', async () => {
    requestMock.mockReset()
    requestMock.mockResolvedValue({
      ok: true,
      items: [],
      response_metadata: { next_cursor: 'more' }
    })
    const api = createSlackIntakeApi('xoxp-1', 'UOWNER', async (id) => id)
    expect((await api.marked({ quick: true })).complete).toBe(false)
    const lists = requestMock.mock.calls.filter((call) => call[1] === 'reactions.list')
    expect(lists).toHaveLength(1)
    expect(lists[0]?.[2]).toMatchObject({ limit: 20 })
    requestMock.mockReset()
  })

  it('says the read is partial when reactions run past the pages it reads', async () => {
    requestMock.mockReset()
    requestMock.mockResolvedValue({
      ok: true,
      items: [],
      response_metadata: { next_cursor: 'more' }
    })
    const api = createSlackIntakeApi('xoxp-1', 'UOWNER', async (id) => id)
    expect((await api.marked()).complete).toBe(false)
    requestMock.mockReset()
  })

  it('a marked voice message still waiting for its words is held, in a read that reached the end', async () => {
    setSlackVoiceBook(() => ({
      textOf: () => undefined,
      ask: () => 'soon',
      late: () => [],
      lateRead: () => undefined,
      run: async () => undefined
    }))
    requestMock.mockReset()
    requestMock.mockResolvedValue({
      ok: true,
      items: [
        {
          type: 'message',
          channel: 'D0AAAAAAAAA',
          message: {
            ts: '1792600000.000100',
            user: 'U1',
            text: '',
            files: [{ id: 'F1', subtype: 'slack_audio' }],
            reactions: [{ name: 'space_invader', users: ['UOWNER'] }]
          }
        }
      ]
    })
    const api = createSlackIntakeApi('xoxp-1', 'UOWNER', async (id) => id)
    expect(await api.marked()).toEqual({
      drafts: [],
      complete: false,
      held: [hqIntakeKey({ channel: 'D0AAAAAAAAA', ts: '1792600000.000100' })],
      toEnd: true
    })
    setSlackVoiceBook(null)
    requestMock.mockReset()
  })

  it('skips mentions from bots and apps, keeps people', async () => {
    requestMock.mockReset()
    requestMock.mockResolvedValueOnce({
      ok: true,
      messages: {
        matches: [
          {
            channel: { id: 'C1' },
            ts: '1792600010.000100',
            user: 'UALERT',
            text: '<@UOWNER> path was dead'
          },
          {
            channel: { id: 'C1' },
            ts: '1792600011.000100',
            user: 'UAPP',
            bot_id: 'B1',
            text: '<@UOWNER> deploy done'
          },
          {
            channel: { id: 'C1' },
            ts: '1792600012.000100',
            user: 'UANN',
            text: '<@UOWNER> please look'
          }
        ]
      }
    })
    const api = createSlackIntakeApi(
      'xoxp-1',
      'UOWNER',
      async (id) => id,
      async (id) => id === 'UALERT'
    )
    const drafts = await api.mentioned(0)
    expect(drafts.map((draft) => draft.authorSlackId)).toEqual(['UANN'])
    requestMock.mockReset()
  })

  it('keeps only allowed direct messages, with their thread, out of a mixed owner search', async () => {
    const entry = {
      user: 'UANN',
      channel: { id: 'D1' },
      ts: '1792600012.000100',
      text: 'Question?',
      permalink: 'https://acme.slack.com/archives/D1/p1792600012000100?thread_ts=1792600010.000100'
    }
    requestMock.mockResolvedValueOnce({
      ok: true,
      messages: {
        matches: [
          entry,
          { ...entry, bot_id: 'B1' },
          { ...entry, user: 'UOWNER' },
          { ...entry, user: 'UOTHER' },
          { ...entry, channel: { id: 'C1' } }
        ]
      }
    })
    const api = createSlackIntakeApi(
      'test',
      'UOWNER',
      async (id) => id,
      async () => false,
      null,
      (user) => user === 'UANN'
    )
    const found = await api.mentioned(0)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      directRequest: true,
      authorSlackId: 'UANN',
      threadTs: '1792600010.000100'
    })
    requestMock.mockReset()
  })

  it('reads a direct channel tag even when the separate DM search failed', async () => {
    const entry = {
      channel: { id: 'COWNER' },
      ts: '1797499958.720629',
      user: 'UANN',
      text: '<@USECOND> <@UOWNER> can you check?'
    }
    requestMock.mockImplementation(async (_token, _method, params) => {
      if (params.query !== '<@UOWNER>') {
        throw new Error('DM search unavailable')
      }
      return {
        messages: {
          matches: [
            entry,
            entry,
            { ...entry, ts: '1797499959.000100', text: '<@UOWNER2> only' },
            { ...entry, ts: '1797499959.000200', user: 'UOWNER' },
            { ...entry, ts: '1797499959.000300', bot_id: 'B1' }
          ]
        }
      }
    })
    try {
      const api = createSlackIntakeApi(
        'test',
        'UOWNER',
        async (id) => id,
        async () => false,
        null,
        () => false
      )
      const drafts = await api.mentioned(0)
      expect(drafts).toMatchObject([
        {
          channel: 'COWNER',
          via: 'mention',
          venue: 'channel',
          directRequest: true,
          ts: '1797499958.720629'
        }
      ])
    } finally {
      requestMock.mockReset()
    }
  })

  it('remembers the owner question an answer came to after search stops returning it', async () => {
    const dm = (ts: string, user: string, text: string, extra = {}) => ({
      channel: { id: 'D1' },
      ts,
      user,
      text,
      ...extra
    })
    // The search looks back a week at most, by the real clock.
    const ago = (minutes: number) => `${Math.floor(Date.now() / 1000) - minutes * 60}.000100`
    const question = dm(ago(180), 'UOWNER', 'Run the export?', { bot_id: 'B1' })
    const answer = dm(ago(5), 'UANN', 'ok')
    const state = { windows: new Map(), partial: () => {} }
    const read = (matches: unknown[]) => {
      requestMock.mockResolvedValue({ ok: true, messages: { matches } })
      return createSlackIntakeApi(
        'test',
        'UOWNER',
        async (id) => id,
        async () => false,
        null,
        (user) => user === 'UANN',
        state
      ).mentioned(Date.now() - 2 * 3600_000)
    }
    try {
      await read([question])
      const [draft] = await read([answer])
      expect(draft.talk?.map((line) => [line.mine, line.text])).toEqual([
        [true, 'Run the export?'],
        [false, 'ok']
      ])
    } finally {
      requestMock.mockReset()
    }
  })

  it('tells what the owner typed from what his agents posted in his name', async () => {
    const at = Math.floor(Date.now() / 1000)
    const line = (offset: number, text: string, extra = {}) => ({
      channel: { id: 'D1' },
      ts: `${at - offset}.000100`,
      user: 'UOWNER',
      text,
      ...extra
    })
    const footer = { type: 'context', elements: [{ type: 'mrkdwn', text: '\u21b3 via Claude' }] }
    const matches = [
      line(60, 'typed'),
      line(50, 'app', { bot_id: 'B1' }),
      line(40, 'block', { blocks: [footer] }),
      line(30, 'text \u21b3 app \u00b7 ref abc123'),
      line(20, 'done, via Claude'),
      { ...line(10, 'hi'), user: 'UANN' }
    ]
    requestMock.mockResolvedValue({ ok: true, messages: { matches } })
    try {
      const [draft] = await createSlackIntakeApi(
        'test',
        'UOWNER',
        async (id) => id,
        async () => false,
        null,
        (user) => user === 'UANN',
        { windows: new Map(), partial: () => {} }
      ).mentioned(Date.now() - 2 * 3600_000)
      expect(draft.talk?.filter((said) => said.hand).map((said) => said.text)).toEqual(['typed'])
    } finally {
      requestMock.mockReset()
    }
  })

  it('catches up beyond page one after sleep even when the first retry is partial', async () => {
    const now = Date.now()
    const entry = {
      user: 'UANN',
      channel: { id: 'COWNER' },
      text: '<@UOWNER> check',
      ts: String((now - 4 * 3600_000) / 1000),
      thread_ts: '123.456'
    }
    const recent = { ...entry, ts: String((now - 60000) / 1000) }
    let fail = true
    const state = {
      windows: new Map([['<@UOWNER>', { since: now - 5 * 3600_000, page: 1 }]]),
      partial: () => {}
    }
    requestMock.mockImplementation(async (_token, _method, params) => {
      if (params.page === 2 && fail) {
        throw new Error('outage')
      }
      return {
        messages: { matches: params.page === 1 ? [recent] : [recent, entry], paging: { pages: 2 } }
      }
    })
    try {
      const api = createSlackIntakeApi(
        'test',
        'UOWNER',
        async (id) => id,
        async () => false,
        null,
        undefined,
        state
      )
      expect((await api.mentioned(now - 2 * 3600_000)).map((d) => d.ts)).toEqual([recent.ts])
      fail = false
      expect((await api.mentioned(now - 2 * 3600_000)).map((d) => [d.ts, d.threadTs])).toEqual([
        [recent.ts, '123.456'],
        [entry.ts, '123.456']
      ])
    } finally {
      requestMock.mockReset()
    }
  })

  it('collects each link once', () => {
    expect(slackTextLinks('<https://a.dev/x|x> and <https://a.dev/x> <mailto:a@b.c|a>')).toEqual([
      'https://a.dev/x'
    ])
  })
})

describe('slackMessageUrl', () => {
  it('builds a message link, with the thread for a reply', () => {
    expect(slackMessageUrl('https://acme.slack.com/', 'D1', '1792600000.000100', null)).toBe(
      'https://acme.slack.com/archives/D1/p1792600000000100'
    )
    expect(slackMessageUrl('https://acme.slack.com', 'C1', '2.000200', '1.000100')).toBe(
      'https://acme.slack.com/archives/C1/p2000200?thread_ts=1.000100&cid=C1'
    )
  })
})
