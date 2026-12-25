import { describe, expect, it } from 'vitest'
import { hqOwnerSummaryTasks, hqSummaryCardText } from './hq-meeting-summary'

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
      '• Боб, Энн — сверка.',
      '• Я, Энн: созвон.',
      '• *Энн*, я — план.',
      '• <@U1> — письмо.',
      '• Боб — отправить Энн: файл.',
      '• Боб — скинуть; ошибки — Энн.',
      '• Энни — другая.',
      '• Открыто: Энн — кто ведёт?',
      '',
      '*Решения*',
      '• Энн — согласна.'
    ].join('\n')
    expect(hqOwnerSummaryTasks(text, [...NAMES, '<@U1>'])).toEqual([
      '• Энн — отчёт — завтра.',
      '• Боб, Энн — сверка.',
      '• Я, Энн: созвон.',
      '• *Энн*, я — план.',
      '• <@U1> — письмо.'
    ])
  })

  it('reads a summary under an opening line, in English and without a tasks heading', () => {
    expect(
      tasks('From the call\nMeeting notes: Acme\n- Bob - tests\n- ann smith - the export')
    ).toEqual(['- ann smith - the export'])
  })

  it.each([
    ['prose', 'Итоги созвона\nНаша Энн — молодец, а Энн, как решили, — ждёт'],
    ['not a summary', 'Задачи\n• Энн — отчёт'],
    ['a report line', 'Драфт проверяет: Энн\nЭнн: проверь'],
    ['a retelling without a task list', 'Итоги созвона\n• Энн: данные собраны'],
    ['a week report', 'Итоги недели\n• Энн — закрыла 5 задач'],
    ['someone else', 'Итоги созвона\nЗадачи\n• Боб — позвать Энн']
  ])('gives nothing for %s', (_name, text) => {
    expect(tasks(text)).toEqual([])
  })

  it('gives nothing without names', () => {
    expect(hqOwnerSummaryTasks('Итоги\n• Энн — отчёт', ['', ' '])).toEqual([])
  })
})

it('puts the owner tasks above a summary that is longer than the card', () => {
  const text = `Итоги Acme sync\n${'x'.repeat(5000)}\nЗадачи\n• Энн — отчёт`
  const card = hqSummaryCardText(text, ['• Энн — отчёт']).slice(0, 4000)
  expect(card.startsWith('Итоги Acme sync\nYour tasks:\n• Энн — отчёт\n')).toBe(true)
})
