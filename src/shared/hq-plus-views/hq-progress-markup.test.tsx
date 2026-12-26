// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { HqProgress } from '../hq-progress'
import {
  hqProgressDoneWords,
  hqProgressWords
} from '../../../mobile/src/hq-plus/mobile-hq-progress-words'
import { HqPlusProgress } from './HqPlusProgress'
import { hqProgressLines } from './hq-progress-colors'
import { hqProgressSample } from './hq-progress-sample'

afterEach(cleanup)

const say = (_key: string, fallback: string, values: Record<string, unknown> = {}): string =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name]))
const words = hqProgressWords(say, 'en')

function draw(progress: HqProgress = hqProgressSample) {
  const onOpenPoint = vi.fn()
  const onOpenReport = vi.fn()
  render(<HqPlusProgress progress={progress} words={words} {...{ onOpenPoint, onOpenReport }} />)
  return { onOpenPoint, onOpenReport }
}
const track = (title: string) => screen.getByRole('group', { name: title })
const names = (title: string) =>
  within(track(title))
    .getAllByRole('button')
    .map((point) => point.getAttribute('aria-label'))

it('every point says its stage and its state, and an unwritten stage is never called done', () => {
  draw()
  expect(names('Выгрузки по просьбе из чата')).toEqual([
    'Request: done',
    'Plan: done',
    'Doing: no record that it was done',
    'Checking: now here',
    'Works: not started',
    'Accepted: not started'
  ])
  const unknown = screen.getByRole('group', { name: /^Бот заполняет поле/ })
  const points = within(unknown).getAllByRole('button')
  expect(points.map((point) => point.dataset.state)).toEqual(Array(6).fill('unknown'))
  expect(unknown.closest('li')?.textContent).toContain('Stage unknown')
  expect(unknown.closest('li')?.textContent).toContain('Plan says: идёт, ждёт ответа Ann')
})

it('a point opens its own chat; one with nothing to open stays reachable and opens nothing', () => {
  const { onOpenPoint } = draw()
  const [ask, , doing] = within(track('Выгрузки по просьбе из чата')).getAllByRole('button')
  fireEvent.click(doing)
  expect(onOpenPoint).not.toHaveBeenCalled()
  expect(doing.getAttribute('aria-disabled')).toBe('true')
  expect(doing.hasAttribute('disabled')).toBe(false)
  fireEvent.click(ask)
  expect(onOpenPoint).toHaveBeenCalledTimes(1)
  expect(onOpenPoint.mock.calls[0][0].chat).toEqual({ sessionId: 'T3-ask', messageId: null })
})

it('a point with only a page opens too', () => {
  const [project] = hqProgressSample.projects
  const [task] = project.tasks
  const points = task.points.map((point) =>
    point.stage === 'plan' ? { ...point, chat: null, page: 'runs/acme.md' } : point
  )
  const { onOpenPoint } = draw({
    ...hqProgressSample,
    projects: [{ ...project, tasks: [{ ...task, points }] }]
  })
  fireEvent.click(screen.getByRole('button', { name: 'Plan: done' }))
  expect(onOpenPoint.mock.calls[0][0].page).toBe('runs/acme.md')
})

it('a title is a button only when there is a report', () => {
  const { onOpenReport } = draw()
  fireEvent.click(screen.getByRole('button', { name: 'Первая линия читает все источники' }))
  expect(onOpenReport.mock.calls[0][0]).toBe('runs/acme/report-T1.md')
  expect(screen.queryByRole('button', { name: 'Поиск с полным чтением' })).toBeNull()
})

it('accepted and old tasks are not drawn until opened', () => {
  draw()
  expect(screen.queryByText('Старая задача')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Old, no stage recorded: 2' }))
  expect(names('Старая задача')).toHaveLength(6)
  expect(screen.queryByText('Кнопка «Повторить»')).toBeNull()
})

it('a project keeps its colour wherever urgency puts it, and five projects get five', () => {
  const keys = ['store', 'docs', 'bot', 'site', 'desk']
  expect(hqProgressLines(keys)).toEqual(hqProgressLines(keys.toReversed()))
  expect(new Set(hqProgressLines(keys).values()).size).toBe(5)
})

it('without the press the rows are the ones Done stands beside, closed ones folded too', () => {
  const [project] = hqProgressSample.projects
  const [task, ...others] = project.tasks
  const closed = [
    { plan: 'p', title: 'Acme plan', tasks: [{ ...task, key: 'c', title: 'Closed' }] }
  ]
  const rows = (press: object): (string | null)[] => {
    const { container, unmount } = render(
      <HqPlusProgress
        progress={{
          ...hqProgressSample,
          projects: [{ ...project, tasks: [task, ...others], closed }]
        }}
        words={words}
        owner={{
          words: hqProgressDoneWords(say, 'en'),
          busy: new Set(),
          onOpenTask: vi.fn(),
          ...press
        }}
        onOpenPoint={vi.fn()}
        onOpenReport={vi.fn()}
      />
    )
    expect(container.querySelectorAll('.hqg-done').length > 0).toBe('onDone' in press)
    const found = [...container.querySelectorAll('.hqg-title, .hqg-fold')].map((n) => n.textContent)
    unmount()
    return found
  }
  const onPhone = rows({})
  expect(onPhone).toContain('Acme plan · Closed, waits for your Done: 1')
  expect(onPhone).toEqual(rows({ onDone: vi.fn(), onReturn: vi.fn() }))
})
