import { describe, expect, it } from 'vitest'
import { hqDirectCard, hqDirectVersion } from '../main/hq-today/hq-slack-request-cards'
import { hqIntakeBellItem, readHqIntake } from './hq-slack-intake'
import { hqOwnerSummaryTasks } from './hq-meeting-summary'

const NAMES = ['Энн', 'Ann', 'Ann Smith']
const tasks = (text: string) => hqOwnerSummaryTasks(text, NAMES)

describe('hqOwnerSummaryTasks', () => {
  it('reads the lines where the owner is an assignee, in every form a summary uses', () => {
    const text = [
      '*Итоги Acme sync · 04.12*',
      '• Энн: рассказала про релиз.',
      '*Задачи Боба (<https://acme.example/t|T-1>)*',
      '• Энн — так сказал Боб.',
      '',
      '_Задачи_',
      '• Энн — отчёт — завтра.',
      '• Боб & Энн — сверка.',
      '• Я, Энн: созвон.',
      '• *Энн*, я — план.',
      '• Энн (до 18:00) — письмо.',
      '• <@U1> — ответ.',
      '• Боб — отправить Энн: файл.',
      '• Боб — скинуть; ошибки — Энн.',
      '• Энни — другая.',
      '• Открыто: Энн — кто ведёт?',
      '',
      '*Решения*',
      '• Энн — согласна.'
    ].join('\n')
    expect(hqOwnerSummaryTasks(text, [...NAMES, '<@U1>'])).toEqual([
      'Энн — отчёт — завтра.',
      'Боб & Энн — сверка.',
      'Я, Энн: созвон.',
      'Энн, я — план.',
      'Энн (до 18:00) — письмо.',
      '<@U1> — ответ.'
    ])
  })

  it.each([
    'From the call\nMeeting notes: Acme\nAction items:\n- Bob - tests\n- ann smith - the export',
    'Acme sync: summary\nNext steps\n1. ann smith - the export'
  ])('reads an English summary', (text) => {
    expect(tasks(text)).toEqual(['ann smith - the export'])
  })

  it.each([
    '*Решения:*',
    '💡 Решения',
    ':bulb: Решения',
    'Решения: берём X',
    'Обсуждение — кратко'
  ])('stops at the heading %s', (heading) => {
    expect(tasks(`Итоги\nЗадачи на неделю\n• Боб — тесты\n${heading}\n• Энн — согласна`)).toEqual(
      []
    )
  })

  it.each([
    ['prose', 'Итоги созвона\nЗадачи\nНаша Энн — молодец, а Энн, как решили, — ждёт'],
    ['not a summary', 'Задачи\n• Энн — отчёт'],
    ['a report line', 'Драфт проверяет: Энн\nЭнн: проверь'],
    ['a retelling without a task list', 'Итоги созвона\n• Энн: данные собраны'],
    ['a list that is not of tasks', 'Итоги голосования\nЭнн — 5 голосов'],
    ['someone else', 'Итоги созвона\nЗадачи\n• Боб — позвать Энн']
  ])('gives nothing for %s', (_name, text) => {
    expect(tasks(text)).toEqual([])
  })

  it('gives nothing without names', () => {
    expect(hqOwnerSummaryTasks('Итоги\nЗадачи\n• Энн — отчёт', ['', ' '])).toEqual([])
  })
})

it('a card keeps the tasks through storage, and a changed task past the cut updates it', () => {
  const draft = {
    channel: 'C1',
    ts: '1800000000.000100',
    threadTs: null,
    author: 'Bob',
    authorSlackId: 'UBOB',
    venue: 'channel' as const,
    text: 'x'.repeat(4000),
    links: [],
    files: [],
    permalink: null,
    at: 1,
    via: 'mention' as const,
    directRequest: true as const,
    ownerTasks: ['Энн — отчёт']
  }
  const stored = readHqIntake(hqIntakeBellItem(hqDirectCard(draft)).refId ?? null)
  expect(stored).toMatchObject({ ownerTasks: ['Энн — отчёт'], summary: 'Your tasks: Энн — отчёт' })
  expect(hqDirectVersion(stored!)).toBe(hqDirectVersion(draft))
  expect(hqDirectVersion({ ...draft, ownerTasks: ['Энн — план'] })).not.toBe(hqDirectVersion(draft))
})
