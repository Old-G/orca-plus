import { afterEach, expect, it, vi } from 'vitest'
import { readSlackRequests, type SlackSearchState } from './slack-intake-search'
import { plainSlackText } from './slack-plain-text'
import { slackRequest } from './slack-request'

vi.mock('./slack-request', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  slackRequest: vi.fn()
}))

afterEach(() => vi.mocked(slackRequest).mockReset())

const NOW = Date.now()
const ts = (minutesAgo: number) => `${Math.floor(NOW / 1000) - minutesAgo * 60}.000100`
const SUMMARY = 'Итоги Acme sync\nЗадачи\n• Боб — тесты\n• Энн — отчёт'
const post = (text: string, over: Record<string, unknown> = {}) => ({
  channel: { id: 'C1' },
  user: 'UBOB',
  ts: ts(10),
  text,
  ...over
})

type Rows = Record<string, unknown>[] | Error
async function read(answers: Record<string, Rows>, state?: Partial<SlackSearchState>) {
  vi.mocked(slackRequest).mockImplementation(async (_token, _method, params) => {
    const rows = answers[String(params?.query)] ?? []
    if (rows instanceof Error) {
      throw rows
    }
    return { messages: { matches: rows, paging: { pages: 1 } } }
  })
  return await readSlackRequests({
    token: 't',
    owner: 'UOWNER',
    ownerNames: ['Энн', 'Ann Smith'],
    since: NOW - 2 * 60 * 60_000,
    name: async () => 'Bob',
    isBot: async (id) => id === 'UBOT',
    direct: () => true,
    state: { windows: new Map(), partial: () => {}, ...state }
  })
}

it('raises one card for a summary with a task of the owner and leaves its text as posted', async () => {
  const drafts = await read({ Энн: [post(SUMMARY)], Ann: [post(SUMMARY)] })
  expect(drafts).toHaveLength(1)
  expect(drafts[0]).toMatchObject({ channel: 'C1', via: 'mention', directRequest: true })
  expect(drafts[0].ownerTasks).toEqual(['Энн — отчёт'])
  expect(drafts[0].text).toBe(plainSlackText(SUMMARY))
})

it('raises one card when the same summary also @mentions him', async () => {
  const row = post(`${SUMMARY}\n<@UOWNER>`)
  const drafts = await read({ '<@UOWNER>': [row], 'with:<@UOWNER>': [row], Энн: [row] })
  expect(drafts).toHaveLength(1)
  expect(drafts[0].ownerTasks).toEqual(['Энн — отчёт'])
  expect(drafts[0].text).toBe(plainSlackText(row.text))
})

it('raises nothing without his line, from him, from a bot, answered by him, or older than the window', async () => {
  const drafts = await read({
    Энн: [
      post('Итоги Acme sync\nЗадачи\n• Боб — показать Энн', { ts: ts(1) }),
      post('Спросите, Энн посмотрит', { ts: ts(2) }),
      post(SUMMARY, { ts: ts(3), user: 'UOWNER' }),
      post(SUMMARY, { ts: ts(4), user: 'UBOT' }),
      post(SUMMARY, { ts: ts(5) }),
      post(SUMMARY, { ts: ts(60 * 5) })
    ],
    'with:<@UOWNER>': [post('Беру', { user: 'UOWNER', ts: ts(0), thread_ts: ts(5) })]
  })
  expect(drafts).toEqual([])
})

it('keeps the key when an edit adds his task, so the same card is raised', async () => {
  const before = await read({
    '<@UOWNER>': [post('Итоги Acme sync <@UOWNER>\nЗадачи\n• Боб — тесты')]
  })
  const after = await read({ Энн: [post(SUMMARY)] })
  expect([after[0].channel, after[0].ts]).toEqual([before[0].channel, before[0].ts])
  expect(after[0].text).not.toBe(before[0].text)
})

it('a failed name search costs nothing else, and a name search alone does not hide a dead main search', async () => {
  const partial = vi.fn()
  const asked = post('<@UOWNER> готово?')
  const drafts = await read({ '<@UOWNER>': [asked], Энн: new Error('ratelimited') }, { partial })
  expect(drafts).toHaveLength(1)
  expect(partial).not.toHaveBeenCalled()
  await expect(
    read({
      '<@UOWNER>': new Error('down'),
      'with:<@UOWNER>': new Error('down'),
      Энн: [post(SUMMARY)]
    })
  ).rejects.toThrow('down')
})

it('leaves DMs to the direct searches', async () => {
  const state = { talk: new Map() }
  const drafts = await read({ Энн: [post(SUMMARY, { channel: { id: 'D1' } })] }, state)
  expect(drafts).toEqual([])
  expect(state.talk.size).toBe(0)
})

it('waits when the threads he answers in could not be read', async () => {
  const drafts = await read({ 'with:<@UOWNER>': new Error('down'), Энн: [post(SUMMARY)] })
  expect(drafts).toEqual([])
})

it('looks for his name less often than for mentions', async () => {
  const windows = new Map()
  await read({}, { windows })
  await read({}, { windows })
  const asked = vi.mocked(slackRequest).mock.calls.map(([, , params]) => params?.query)
  expect(asked.filter((query) => query === 'Энн')).toHaveLength(1)
  expect(asked.filter((query) => query === '<@UOWNER>')).toHaveLength(2)
})
