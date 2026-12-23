import { beforeEach, expect, it, vi } from 'vitest'
import type * as SlackRequestModule from './slack-request'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('./slack-request', async (importOriginal) => ({
  ...(await importOriginal<typeof SlackRequestModule>()),
  slackRequest: requestMock
}))

import type { HqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { pollHqSlackIntake } from '../hq-today/hq-slack-intake'
import { createSlackIntakeApi } from './slack-reader-api'

const AT = 1792600000
const NOW = (AT + 3600) * 1000

function voice(transcription?: Record<string, unknown>) {
  return {
    name: 'audio_message.m4a',
    mimetype: 'audio/mp4',
    subtype: 'slack_audio',
    ...(transcription ? { transcription } : {})
  }
}

function heard(content: string, more = false) {
  return voice({ status: 'complete', preview: { content, has_more: more } })
}

function said(offset: number, text: string, files?: unknown[], channel = 'D1') {
  return {
    channel: { id: channel },
    ts: `${AT + offset}.000100`,
    user: 'UANN',
    text,
    ...(files ? { files } : {})
  }
}

async function poll(matches: unknown[], raised = new Map<string, string | null>()) {
  requestMock.mockImplementation(async (_token: string, method: string) =>
    method === 'search.messages' ? { messages: { matches } } : { items: [] }
  )
  const synced: PulseBellInput[][] = []
  const notes: string[] = []
  const api = createSlackIntakeApi(
    'test',
    'UOWNER',
    async () => 'Ann',
    async () => false,
    null,
    () => true
  )
  await pollHqSlackIntake(
    {
      read: async (run) => run(api),
      raised: () => raised,
      localRequests: () => true,
      guess: async () => ({ repoId: null, project: null, summary: '' }),
      sync: (_kind, items) => void synced.push([...items]),
      noteMark: (_key, outcome) => void notes.push(outcome),
      now: () => NOW
    },
    { background: true }
  )
  const cards = (synced[0] ?? []).map((item) => JSON.parse(item.refId ?? '{}') as HqIntake)
  return { cards, notes, items: synced[0] ?? [] }
}

beforeEach(() => requestMock.mockReset())

it('a voice message without a transcript never becomes a router card', async () => {
  const unheard = [
    voice(),
    voice({ status: 'processing' }),
    voice({ status: 'failed' }),
    voice({ status: 'complete', preview: { content: ' ' } }),
    { name: 'Clip', mimetype: 'audio/mp4', filetype: 'm4a' }
  ]
  // The log writes a reason once per message, so each case is its own message.
  for (const [index, file] of unheard.entries()) {
    const { cards, notes } = await poll([said(index, '', [file])])
    expect(cards).toEqual([])
    expect(notes).toHaveLength(2)
    expect(notes[0]).toMatch(/^Slack transcription /)
    expect(notes[1]).toBe('no card: a voice message without a transcript')
  }
  expect((await poll([said(0, '<@UOWNER>', [voice()], 'C1')])).cards).toEqual([])
})

it('an open card of an unheard voice message closes; pictures and documents keep theirs', async () => {
  const open: HqIntake = {
    channel: 'D1',
    ts: `${AT}.000100`,
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'UANN',
    venue: 'dm',
    text: '',
    links: [],
    files: ['audio_message.m4a'],
    permalink: null,
    at: AT * 1000,
    via: 'mention',
    directRequest: true,
    repoId: null,
    project: null,
    summary: ''
  }
  const raised = new Map([[`hq-intake:D1:${open.ts}`, JSON.stringify(open)]])
  expect((await poll([said(0, '', [voice()])], raised)).cards).toEqual([])

  for (const file of [
    { name: 'shot.png', mimetype: 'image/png' },
    { name: 'plan.pdf', mimetype: 'application/pdf' },
    { name: 'Recording.mp4', mimetype: 'video/mp4' }
  ]) {
    expect((await poll([said(0, '', [file])])).cards).toHaveLength(1)
    expect((await poll([said(0, '', [voice(), file])])).cards).toHaveLength(1)
  }
})

it('a voice message with a transcript is routed by its text', async () => {
  const { cards, notes, items } = await poll([said(0, '', [heard('Проверь оплату на сайте')])])
  expect(cards).toHaveLength(1)
  // The log says what Slack sent, never the words; the card does not keep it.
  expect(notes[0]).toBe('Slack transcription complete, file_access absent')
  expect(notes.join()).not.toContain('оплату')
  expect(items[0].refId).not.toContain('voiceNote')
  expect(cards[0]).toMatchObject({ text: 'Проверь оплату на сайте\n:voice_message:', files: [] })

  const cut = await poll([said(0, '', [heard('Check the payment form', true)])])
  expect(cut.cards[0].text).toBe('Check the payment form…\n:voice_message:')

  const channel = await poll([said(0, '<@UOWNER>', [heard('Check the payment form')], 'C1')])
  expect(channel.cards[0].text).toBe('Check the payment form\n:voice_message:')

  expect((await poll([said(0, '', [heard('Спасибо большое')])])).cards).toEqual([])
})

it('what the voice message does not say in full never hides it', async () => {
  // Slack gave only the start: a greeting there is not the whole message.
  const cut = await poll([said(0, '', [heard('Привет', true)])])
  expect(cut.cards.map(({ text }) => text)).toEqual(['Привет…\n:voice_message:'])

  const clips = await poll([said(0, '', [heard('Привет', true), heard('Спасибо')])])
  expect(clips.cards).toHaveLength(1)

  const nameless = await poll([said(0, '', [voice(), { id: 'F1', mode: 'hidden_by_limit' }])])
  expect(nameless.cards[0].files).toEqual(['audio_message.m4a', 'file'])

  const shared = { ...said(0, '', [voice()]), attachments: [{ text: 'Please pay the invoice' }] }
  expect((await poll([shared])).cards[0].files).toEqual(['audio_message.m4a', 'attachment'])

  // Held back by Slack without a kind: it may be a picture.
  const stub = await poll([said(0, '', [{ id: 'F1', file_access: 'check_file_info' }])])
  expect(stub.cards).toHaveLength(1)
  expect(stub.notes).toEqual(['Slack transcription absent, file_access check_file_info'])

  const beside = await poll([said(300, 'Привет'), said(320, '', [voice()])])
  expect(beside.cards).toEqual([])
  expect(beside.notes).toContain('no card: a voice message without a transcript')
})

it('a voice message sent with text is routed by the text', async () => {
  const text = 'Посмотри задачу про оплату'
  const one = await poll([said(0, text, [voice()])])
  expect(one.cards).toHaveLength(1)
  expect(one.cards[0]).toMatchObject({ text, files: ['audio_message.m4a'] })

  for (const matches of [
    [said(0, '', [voice()]), said(20, text)],
    [said(0, text), said(20, '', [voice()])]
  ]) {
    const { cards } = await poll(matches)
    expect(cards).toHaveLength(1)
    expect(cards[0].text.trim()).toBe(text)
  }
})
