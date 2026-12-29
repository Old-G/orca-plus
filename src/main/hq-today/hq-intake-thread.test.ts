import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HqSlackLedgerMessage } from './hq-slack-ledger-reader'
import { createSlackLedgerApi } from '../slack/slack-ledger-api'
import { hqIntakeThreadOf } from './hq-intake-thread'

const line = (
  ts: string,
  user: string | null,
  text: string,
  bot = false
): HqSlackLedgerMessage => ({
  channel: 'C0ACME',
  ts,
  threadTs: '1.0',
  user,
  text,
  rawText: text,
  permalink: null,
  dm: false,
  bot
})

// Custom build (hq-intake-thread, owner 03.11): the chat got the last five lines and no task link.
describe('hqIntakeThreadOf', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('gives the request, the owner as «You», the bot and every link in the thread', async () => {
    const thread = await hqIntakeThreadOf(
      [
        line('1.0', 'U_ANN', 'Could we connect Search Console to the shop MCP?'),
        line('1.1', null, 'Task created: https://app.clickup.com/t/31632516/DEV-18635.', true),
        line('1.2', 'U_OWNER', 'Принял, see https://gitlab.com/acme/shop/-/merge_requests/7'),
        line('1.3', 'U_ANN', '   '),
        line('1.4', 'U_ANN', 'Я только рад)')
      ],
      'U_OWNER',
      async (id) => (id === 'U_ANN' ? 'Ann' : id)
    )
    expect(thread).toEqual({
      lines: [
        'Ann: Could we connect Search Console to the shop MCP?',
        'Bot: Task created: https://app.clickup.com/t/31632516/DEV-18635.',
        'You: Принял, see https://gitlab.com/acme/shop/-/merge_requests/7',
        'Ann: Я только рад)'
      ],
      links: [
        'https://app.clickup.com/t/31632516/DEV-18635',
        'https://gitlab.com/acme/shop/-/merge_requests/7'
      ],
      read: []
    })
  })

  it('a long thread keeps its root and the newest lines', async () => {
    const messages = Array.from({ length: 50 }, (_, index) =>
      line(`1.${index}`, 'U_BOB', `m${index}`)
    )
    const { lines } = await hqIntakeThreadOf(messages, 'U_OWNER', async () => 'Bob')
    expect(lines).toHaveLength(41)
    expect(lines.slice(0, 3)).toEqual(['Bob: m0', '…', 'Bob: m11'])
    expect(lines.at(-1)).toBe('Bob: m49')
  })

  // Codex 25.12: «To work» put this thread in place of the card's words, and the voice reply was lost.
  it('tells a voice reply in its place, whole, by what was heard in it', async () => {
    const words = `Need it by Friday ${'and more '.repeat(150)}end`
    const voice = {
      id: 'F1',
      mimetype: 'audio/mp4',
      transcription: { status: 'complete', preview: { content: words, has_more: false } }
    }
    vi.stubGlobal('fetch', async () =>
      Response.json({
        ok: true,
        messages: [
          { ts: '1.0', user: 'U_ANN', text: 'The contract' },
          { ts: '1.1', user: 'U_ANN', text: '', files: [voice] },
          { ts: '1.2', user: 'U_ANN', text: '', files: [{ id: 'F2', name: 'scan.png' }] },
          { ts: '1.3', user: 'U_ANN', text: 'Thanks' }
        ]
      })
    )
    const name = async () => 'Ann'
    const api = createSlackLedgerApi('xoxp-test', 'U_OWNER', name, async () => false)
    const read = (await api.thread?.('D0ANN01', '1.0', true)) ?? []
    // The ledger's own readers still see what was typed.
    expect(read.map(({ text }) => text)).toEqual(['The contract', '', '', 'Thanks'])
    expect((await hqIntakeThreadOf(read, 'U_OWNER', name)).lines).toEqual([
      'Ann: The contract',
      `Ann: ${words} :voice_message:`,
      'Ann: Thanks'
    ])
  })

  // Codex 28.12: a caption that only tags someone hid the words, and the card's saved copy went with them.
  it('tells a voice message whose caption only tags people by its words, beside the tags', async () => {
    const clip = (content?: string) => ({
      id: 'F1',
      mimetype: 'audio/mp4',
      ...(content
        ? { transcription: { status: 'complete', preview: { content, has_more: false } } }
        : {})
    })
    const said = (ts: string, text: string, ...files: unknown[]) => ({
      ts,
      user: 'U_ANN',
      text,
      ...(files.length ? { files } : {})
    })
    const long = `Need it by Friday ${'and more '.repeat(150)}end`
    vi.stubGlobal('fetch', async () =>
      Response.json({
        ok: true,
        messages: [
          said('1.0', '<@U_OWNER>', clip('Check the invoice')),
          said('1.1', '<@U_OWNER> <@U_BOB|bob>', clip(long)),
          said('1.2', '<!here>', clip('The site is down')),
          said('1.3', '<@U_OWNER> see the clip', clip('Not told')),
          said('1.4', '<@U_OWNER>'),
          said('1.5', '<@U_OWNER>', clip())
        ]
      })
    )
    const name = async () => 'Ann'
    const api = createSlackLedgerApi('xoxp-test', 'U_OWNER', name, async () => false)
    const read = (await api.thread?.('C0ACME', '1.0', false)) ?? []
    const own = ['1.0', '1.3', '1.4', '1.5']
    expect(await hqIntakeThreadOf(read, 'U_OWNER', name, own)).toEqual({
      lines: [
        'Ann: <@U_OWNER>\n  Check the invoice\n  :voice_message:',
        `Ann: <@U_OWNER> <@U_BOB|bob> ${long} :voice_message:`,
        'Ann: <!here> The site is down :voice_message:',
        'Ann: <@U_OWNER> see the clip',
        'Ann: <@U_OWNER>',
        'Ann: <@U_OWNER>'
      ],
      links: [],
      // Not 1.5: nothing was heard now, so the words the card saved earlier must stay.
      read: ['1.0', '1.3', '1.4']
    })
  })

  it('says which messages of the card it holds, and keeps their lines as typed', async () => {
    const thread = await hqIntakeThreadOf(
      [
        line('1.0', 'U_ANN', 'deploy:\n  image: a\nBob: not Bob'),
        line('1.1', 'U_ANN', ' '),
        line('1.2', 'U_ANN', 'two\nlines')
      ],
      'U_OWNER',
      async () => 'Ann',
      ['1.0', '1.1']
    )
    expect(thread).toEqual({
      lines: ['Ann: deploy:\n    image: a\n  Bob: not Bob', 'Ann: two lines'],
      links: [],
      read: ['1.0']
    })
  })

  // Codex 25.12: a later voice line pushed the request itself out of the excerpt.
  it('a long thread keeps the lines of the card, whole, wherever they stand', async () => {
    const asked = `Fix the price ${'x'.repeat(900)}`
    const messages = Array.from({ length: 50 }, (_, index) =>
      line(`1.${index}`, 'U_BOB', index === 5 ? asked : `m${index}`)
    )
    const { lines } = await hqIntakeThreadOf(messages, 'U_OWNER', async () => 'Bob', ['1.5'])
    expect(lines.slice(0, 5)).toEqual(['Bob: m0', '…', `Bob: ${asked}`, '…', 'Bob: m11'])
    expect(lines.at(-1)).toBe('Bob: m49')
  })
})
