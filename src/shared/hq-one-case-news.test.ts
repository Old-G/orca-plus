import { expect, it } from 'vitest'
import { hqJoinDm, type HqDmBurstDraft } from './hq-dm-burst-parts'
import { hqIntakeShownWhole } from './hq-intake-content'
import { hqCaseAskedAt, hqCaseAsks, hqCaseNews } from './hq-one-case-news'

const line = (at: number, text: string, extra: Partial<HqDmBurstDraft> = {}): HqDmBurstDraft => ({
  channel: 'D0ANN01',
  ts: `${at}.000100`,
  threadTs: null,
  authorSlackId: 'UANN',
  author: 'Ann',
  venue: 'dm',
  directRequest: true,
  via: 'mention',
  text,
  links: [],
  files: [],
  at: at * 1000,
  ...extra
})
const joined = (at: number, text: string, extra: Partial<HqDmBurstDraft> = {}) =>
  line(at, text, { joined: true, ...extra })

const first = line(100, 'Почему в отчёте пусто у Боба?')
const ask = 'Можешь ещё проверить вторую колонку?'
const chat = 'спасибо большое'

it('only what joined since is news, once, in its own words', () => {
  const asked = hqJoinDm([first, joined(200, ask)])
  const mixed = hqJoinDm([first, joined(150, chat), joined(200, ask)])
  expect(hqCaseNews(first, asked)).toBe(ask)
  expect(hqCaseNews(first, mixed)).toBe(ask)
  expect(hqCaseNews(first, hqJoinDm([first, joined(150, chat)]))).toBeNull()
  expect(hqCaseNews(asked, asked)).toBeNull()
  expect(hqCaseNews(asked, hqJoinDm([first, joined(200, `${ask} Срочно`)]))).toBeNull()
  // Its own rest, said within minutes, stays quiet as before.
  expect(hqCaseNews(first, hqJoinDm([first, line(110, ask)]))).toBeNull()
  expect(hqCaseNews(null, asked)).toBeNull()
})

it('thanks edited into a request are news, and a file alone is named by its link', () => {
  const talk = hqJoinDm([first, joined(200, chat)])
  expect(hqCaseNews(talk, hqJoinDm([first, joined(200, ask)]))).toBe(ask)
  const file = joined(300, '', { files: ['https://example.com/a.png'] })
  expect(hqCaseNews(talk, hqJoinDm([first, joined(200, chat), file]))).toBe(
    'https://example.com/a.png'
  )
})

it('the card is dated by its last joined line, not by thanks or its own lines', () => {
  expect(hqCaseAskedAt(first)).toBeNull()
  expect(hqCaseAskedAt(hqJoinDm([first, joined(200, chat)]))).toBeNull()
  expect(
    hqCaseAskedAt(hqJoinDm([first, joined(200, ask), joined(300, ask), joined(400, chat)]))
  ).toBe(300_000)
})

it('a card with a joined line or a pile is shown whole', () => {
  const item = (card: HqDmBurstDraft) => ({ refId: JSON.stringify({ ...card, summary: '' }) })
  const pile = {
    kind: 'oge' as const,
    members: [
      { id: 'a', refId: null },
      { id: 'b', refId: null }
    ],
    chat: null,
    trust: null,
    needs: 'unsure' as const
  }
  expect(hqIntakeShownWhole(item(first))).toBe(false)
  expect(hqIntakeShownWhole(item(hqJoinDm([first, line(110, chat)])))).toBe(false)
  expect(hqIntakeShownWhole(item(hqJoinDm([first, joined(200, chat)])))).toBe(true)
  expect(hqIntakeShownWhole({ ...item(first), engine: pile })).toBe(true)
})

it.each([
  'Нужен ещё доступ к CRM',
  'Мне нужна ещё смета по договору',
  'Жду смету до пятницы',
  'Позвони Бобу насчёт сметы',
  'Создай ещё задачу на Боба',
  'Переделай вторую страницу',
  'Измени цену на 50',
  'Не забудь про смету',
  'Ещё не работает оплата на сайте',
  'пришлите договор',
  'запускай',
  'и старое пока не отключай',
  'возвращай плз',
  'Need the invoice by Friday',
  'Call Bob about the invoice',
  'это новый сотрудник',
  'сделаю сегодня',
  '?',
  '🆘',
  // Slack gave only the start of a voice message.
  'Привет…\n:voice_message:'
])('«%s» raises the card it joins', (text) => {
  expect(hqCaseNews(first, hqJoinDm([first, joined(200, text)]))).toBe(text)
})

it.each(['спасибо', 'ок', 'Ок, спасибо!', '👍', '', 'Спасибо\n:voice_message:'])(
  '«%s» leaves the card quiet',
  (text) => {
    expect(hqCaseAsks(line(200, text))).toBe(false)
  }
)
