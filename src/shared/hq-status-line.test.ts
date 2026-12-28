import { expect, it } from 'vitest'
import { hqDid, hqSaid, hqStatusLine } from './hq-status-line'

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
  ["Don't close: I will check at 14:05", at(28, 14, 5)]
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
  'Проверю в 13:33\na\nb\nc'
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
