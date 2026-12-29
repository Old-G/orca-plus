import { expect, it } from 'vitest'
import { hqDid } from './hq-did'
import { hqSaid, hqStatusLine } from './hq-status-line'

const MIN = 60_000
const at = (day: number, hour: number, minute: number): number =>
  new Date(2026, 11, day, hour, minute).getTime()
const NOON = at(28, 12, 0)
const checkAt = (text: string, said = NOON): number | null => hqSaid(text, said).checkAt

it.each([
  ['Собрал.\nПроверю в 13:33.', at(28, 13, 33)],
  ['Не закрывай: жду сборку, в 13:33 проверю сам', at(28, 13, 33)],
  ['Запущено (проверю чат в 23:28)', at(28, 23, 28)],
  ['Проверю в 17:30–17:45', at(28, 17, 45)],
  ['Жду влития до 20:25, страховочная проверка в 21:35', at(28, 20, 25)],
  ['Завтра в 10:00 проверю', at(29, 10, 0)],
  ['Будильник 30.12 в 09:30', at(30, 9, 30)],
  ['Проверю 2 января в 09:30', new Date(2027, 0, 2, 9, 30).getTime()],
  ['Будильник 28.12 в 18:30 МСК', Date.UTC(2026, 11, 28, 15, 30)],
  ["Don't close: I will check at 14:05", at(28, 14, 5)],
  ['I will check tomorrow at 09:00 UTC', Date.UTC(2026, 11, 29, 9, 0)],
  ['Will check at 17:00 (UTC)', Date.UTC(2026, 11, 28, 17, 0)],
  ['Will check at 23:30Z', Date.UTC(2026, 11, 28, 23, 30)],
  ['Will check on 30.12 at 09:00 UTC+5:30', Date.UTC(2026, 11, 30, 3, 30)],
  ['Will check on 30.12 at 09:00 GMT-5', Date.UTC(2026, 11, 30, 14, 0)],
  ['Проверю 30.12 в 18:30 по Москве', Date.UTC(2026, 11, 30, 15, 30)],
  ['Проверю 30.12 в 18:30 по местному времени', at(30, 18, 30)],
  ['I will check tomorrow at 3:00 PM', at(29, 15, 0)],
  ['I will check tomorrow at 3:00 p.m. UTC', Date.UTC(2026, 11, 29, 15, 0)],
  ['I will check tomorrow at 12:15 am', at(29, 0, 15)],
  ['Проверю завтра в 3:00 дня', at(29, 15, 0)],
  ['Проверю сегодня в 9:30 вечера', at(28, 21, 30)],
  ['Проверю завтра в 9:30 утра', at(29, 9, 30)],
  ['I will check at 15:00 if CI is not green', at(28, 15, 0)],
  ['If it is not merged I will check at 15:00', at(28, 15, 0)],
  ['I will not merge and will check at 15:00', at(28, 15, 0)],
  ['Проверю в 15:00 PR #7', at(28, 15, 0)],
  ['Проверю в 15:00 (после сборки)', at(28, 15, 0)],
  ['I will check tomorrow at 11:00 a.m. The window opens at 09:00.', at(29, 11, 0)],
  ["I will check at 3:00 p.m. I won't check Slack.", at(28, 15, 0)],
  ['Will check 30.12 at 11:00 (MSK) after the window opens at 09:00', Date.UTC(2026, 11, 30, 8, 0)],
  ['Will check 30.12 at 11:00 a.m. (UTC). It opens at 09:00', Date.UTC(2026, 11, 30, 11, 0)],
  ['I will check tomorrow at 11:00 a.m. 09:00 is the deploy cutoff.', at(29, 11, 0)],
  ['Will check 30.12 at 11:00 (MSK after the 09:00 rollout)', Date.UTC(2026, 11, 30, 8, 0)],
  ['Will check at 11:00 (MSK) on 30.12', Date.UTC(2026, 11, 30, 8, 0)],
  ['I will check at 3:00 p.m. tomorrow', at(29, 15, 0)],
  ['I will check at 3:00 p.m. Not all is merged.', at(28, 15, 0)],
  ['Проверка в 15:00 если не будет ответа', at(28, 15, 0)]
])('reads when a chat promised to check: %s', (text, expected) => {
  expect(checkAt(text)).toBe(expected)
})

it.each([
  'Проверил в 13:33, всё живо',
  'Проверка прошла в 13:33',
  'Проверка в 11:40 зелёная',
  'Проверю сборку 1.30',
  'Встреча в 15:30',
  'Проверю потом\n```\nпроверю в 13:33\n```',
  '> проверю в 13:33\nГотово',
  'Ann пишет «проверю в 13:33»',
  'Будильник в 13:33 снял',
  'Проверю в пятницу в 13:33',
  'Проверка каждый день в 13:33',
  'Проверю в 13:33\na\nb\nc',
  'Will check tomorrow at 15:00 EST',
  'Will check tomorrow at 15:00 (CET)',
  'Will check tomorrow at 15:00 London time',
  'Will check tomorrow at 15:00 Europe/London',
  'Проверю завтра в 15:00 по Лондону',
  'Проверю завтра в 15:00 по израильскому времени',
  "I won't check at 15:00",
  'I won\u2019t need to check at 15:00',
  'I will not check at 15:00',
  'I will no longer check at 15:00',
  'No need to check at 15:00',
  'Cancelled the check at 15:00',
  'The check at 15:00 is cancelled',
  'The check at 15:00 is no longer needed',
  'Проверки в 15:00 не будет',
  'Будильник на 15:00 не ставлю',
  'Обойдусь без проверки в 15:00',
  'The check at 3:00 p.m. (UTC) is cancelled.',
  'Check at 3:00 p.m. CANCELLED.',
  'The check at 15:00 (UTC) is not needed',
  'Проверка в 18:30 (МСК) отменена',
  'Проверки в 18:30 (МСК) не будет',
  'Will check at 15:00 (UTC) every day'
])('makes no promise of: %s', (text) => {
  expect(checkAt(text)).toBeNull()
})

it('a time said past midnight is the next day, and one just gone is today', () => {
  expect(checkAt('Проверю в 04:22', at(28, 23, 0))).toBe(at(29, 4, 22))
  expect(checkAt('Проверю в 11:50')).toBe(at(28, 11, 50))
  expect(checkAt('Проверю в 09:00')).toBeNull()
})

it('a chat that can close promises and waits for nothing', () => {
  expect(hqSaid('Проверю в 13:33.\nЧат можно закрывать', NOON)).toEqual({
    waitsFor: null,
    checkAt: null,
    checkText: null
  })
  expect(hqSaid('T3: BLOCKED: no key\nmore', NOON).waitsFor).toBe('T3: BLOCKED: no key')
})

it('a passed check speaks at once, and a look at it gives half an hour', () => {
  const said = hqSaid('Не закрывай: проверю в 13:33', NOON)
  const line = (now: number, over: Partial<Parameters<typeof hqStatusLine>[0]> = {}) =>
    hqStatusLine({
      said,
      finishedAt: NOON,
      seenAt: 0,
      cameAt: 0,
      coordinates: false,
      now,
      ...over
    })?.kind ?? null
  const passed = at(28, 13, 34)
  expect(line(passed - 1, { coordinates: true })).toBeNull()
  expect(line(passed, { coordinates: true })).toBe('overdue')
  // Looked at before the time came: the promise still stands.
  expect(line(passed, { seenAt: at(28, 13, 30) })).toBe('overdue')
  expect(line(passed + MIN, { cameAt: passed })).toBeNull()
  expect(line(passed + 30 * MIN, { cameAt: passed })).toBe('overdue')
})

it.each([
  [
    '\n## **Merged**: `PR #7` is in, see [the log](https://acme.dev/7)\n\n- more',
    'Merged: PR #7 is in, see the log'
  ],
  [
    '```sh\nmake ship\n```\n> ship it?\n---\n| a | b |\nShipped and checked.',
    'Shipped and checked.'
  ],
  ['**LEAD \u00b7 Checkout** \u00b7 18:38\n\nRefunds are live.', 'Refunds are live.'],
  ['Готово. Не закрывай: жду сборку', 'Готово. Не закрывай: жду сборку'],
  ['Чат можно закрывать.', null],
  ['**Не закрывай: жду лида**', null],
  ['```\nonly code\n```', null],
  ['', null]
])('a closed chat did %j', (answer, did) => {
  expect(hqDid(answer)).toBe(did)
})

it('a long answer is cut', () => {
  const did = hqDid(`${'word '.repeat(5000)}\nthe end`)
  expect(did?.length).toBe(200)
  expect(did?.endsWith('\u2026')).toBe(true)
})
