import { afterEach, expect, it, vi } from 'vitest'
import { readSlackRequests } from './slack-intake-search'
import { slackRequest } from './slack-request'

vi.mock('./slack-request', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  slackRequest: vi.fn()
}))

afterEach(() => vi.mocked(slackRequest).mockReset())

const NOW = Date.now()
const ts = (minutesAgo: number) => `${Math.floor(NOW / 1000) - minutesAgo * 60}.000100`
const ROOT = ts(100)
const post = (text: string, over: Record<string, unknown> = {}) => ({
  channel: { id: 'C1' },
  user: 'UBOB',
  ts: ts(10),
  text,
  ...over
})
const reply = (text: string, minutesAgo: number, over: Record<string, unknown> = {}) =>
  post(text, { ts: ts(minutesAgo), thread_ts: ROOT, ...over })
const his = (minutesAgo: number, over: Record<string, unknown> = {}) =>
  reply('Смотрю', minutesAgo, { user: 'UOWNER', ...over })

async function read(
  answers: Record<string, Record<string, unknown>[] | Error>,
  ours?: (message: { text: string }) => boolean
) {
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
    ownerNames: ['Энн', 'Ann Smith', 'Ann'],
    since: NOW - 2 * 60 * 60_000,
    name: async () => 'Bob',
    isBot: async (id) => id === 'UBOT',
    direct: () => true,
    state: { windows: new Map(), partial: () => {}, talk: new Map(), ours }
  })
}
const raised = async (text: string) => (await read({ Энн: [post(text)] })).length

it('raises a thread reply that calls him by name although he wrote there before', async () => {
  const drafts = await read({
    Энн: [reply('Энн, поправь отчёт', 10)],
    'with:<@UOWNER>': [his(30)]
  })
  expect(drafts).toHaveLength(1)
  expect(drafts[0]).toMatchObject({ via: 'mention', directRequest: true, threadTs: ROOT })
  expect(drafts[0].ownerTasks).toBeUndefined()
})

it('raises nothing once he answered later in that thread, and an answer elsewhere does not count', async () => {
  const asked = reply('Энн, поправь отчёт', 10)
  expect(await read({ Энн: [asked], 'with:<@UOWNER>': [his(30), his(5)] })).toEqual([])
  const elsewhere = [his(5, { thread_ts: ts(90) }), his(4, { channel: { id: 'C2' } })]
  expect(await read({ Энн: [asked], 'with:<@UOWNER>': elsewhere })).toHaveLength(1)
})

it('raises a channel message until he answers under it', async () => {
  const asked = post('Энн, поправь отчёт')
  expect(await read({ Энн: [asked] })).toHaveLength(1)
  const answer = his(5, { thread_ts: ts(10) })
  expect(await read({ Энн: [asked], 'with:<@UOWNER>': [answer] })).toEqual([])
})

it.each<[string, Record<string, unknown>]>([
  ['signed by the app', { text: 'Статус: в работе\n*Sent using* Claude' }],
  ['posted by a bot token', { bot_id: 'B1' }],
  ['known from our send record', { text: 'Статус: в работе' }]
])('a reply our chat posted as him is not his answer: %s', async (_, over) => {
  const asked = reply('Энн, поправь отчёт', 10)
  const ours = (message: { text: string }) => message.text === 'Статус: в работе'
  expect(await read({ Энн: [asked], 'with:<@UOWNER>': [his(5, over)] }, ours)).toHaveLength(1)
})

it.each([
  'Энн, поправь отчёт',
  '*Энн*, поправь отчёт',
  'Энн! Где отчёт',
  'Готово.\nЭнн, проверь отчёт',
  'Привет, Энн, поправь отчёт',
  'привет Энн! поправь отчёт',
  'Hi Ann -\nplease check the report',
  'Боб, Энн, поправьте отчёт',
  '<@UBOB|Bob>, Энн и Карл, поправьте отчёт',
  'Энн, Боб поправил отчёт, проверь',
  'Энн, спасибо! Ещё поправь отчёт',
  'Ann Smith, please check the report',
  'Hi Ann. Can you check the report?',
  'Hello, Ann. Can you check the report?',
  'Hi Ann can you check the report',
  'Привет Энн глянь отчёт',
  'Привет всем! Энн, глянь отчёт',
  '<@UBOB> Энн, глянь отчёт',
  '@Энн, глянь отчёт',
  '<@UBOB|Bob> и Энн, гляньте отчёт',
  'Hi <@UBOB> and Ann, please check',
  'Hi Ann I need access',
  'Боб С., Энн, гляньте отчёт',
  'Привет, коллеги! Энн, глянь отчёт',
  'Ann, who can check the report?',
  '- Энн, глянь https://example.com/x',
  'Summary: login fails\nAnn, please check it',
  '@Bob and Ann, I need your review',
  'Hi Bob and Ann, I need your review',
  'Боб и Энн, Посмотрите отчёт',
  'Bob, Ann and Carl, We need your review',
  'Энн, поправь задачи\nИтоги Acme sync\nЗадачи\n• Боб — тесты'
])('counts as calling him: %s', async (text) => {
  expect(await raised(text)).toBe(1)
})

it.each([
  'Энн поправит отчёт',
  'Отчёт у Энн, она поправит',
  'Как сказала Энн, отчёт готов',
  'Энн: отчёт готов',
  'Привет, Энн поправила отчёт',
  'Привет всем Энн поправила отчёт',
  'Hi <@UBOB> Ann asked me to ping you',
  'Энн, которая вела отчёт, в отпуске. Кто посмотрит?',
  'Энн — отчёт',
  'Энн, Боб — отчёт',
  '• Боб, Энн — отчёт',
  '• Энн, поддержка — отчёт',
  '• Боб — отдать отчёт Энн',
  'Энн, Боб и Карл поправили отчёт',
  'Боб и Карл, Энн поправила отчёт',
  'Боб и Энн, Карл — отчёт',
  'Энн, которая вела отчёт, в отпуске',
  '&gt; Энн, поправь отчёт\nЭто ещё нужно?',
  'Энна, поправь отчёт',
  'Энн, спасибо!',
  'Спасибо, Энн!',
  'Итоги Acme sync\nЭнн, поправь отчёт\nЗадачи\n• Боб — тесты'
])('does not count as calling him: %s', async (text) => {
  expect(await raised(text)).toBe(0)
})

it('raises one card for a message found by @mention and by both names', async () => {
  const row = post('<@UOWNER> Энн, поправь отчёт')
  const drafts = await read({ '<@UOWNER>': [row], 'with:<@UOWNER>': [row], Энн: [row], Ann: [row] })
  expect(drafts).toHaveLength(1)
})

it('raises nothing from him, from a bot, from a DM, or from before the window', async () => {
  const drafts = await read({
    Энн: [
      post('Энн, раз', { ts: ts(1), user: 'UOWNER' }),
      post('Энн, два', { ts: ts(2), user: 'UBOT' }),
      post('Энн, три', { ts: ts(3), bot_id: 'B1' }),
      post('Энн, четыре', { ts: ts(4), channel: { id: 'D1' } }),
      post('Энн, пять', { ts: ts(60 * 5) }),
      post('Энн, шесть', { ts: ts(60 * 24 * 3) })
    ]
  })
  expect(drafts).toEqual([])
})

it('waits when the threads he answers in could not be read', async () => {
  const asked = reply('Энн, поправь отчёт', 10)
  expect(await read({ 'with:<@UOWNER>': new Error('down'), Энн: [asked] })).toEqual([])
})
