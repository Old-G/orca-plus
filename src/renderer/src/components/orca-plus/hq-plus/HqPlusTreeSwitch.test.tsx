// @vitest-environment happy-dom
// Custom build (P5): switching loses nothing of the chat tree, a point opens the chat that was recorded,
// and a failed read is said in words over the lines already shown.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqProgressFacts } from '../../../../../shared/hq-progress'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import type { HqWorkStageRecord } from '../../../../../shared/hq-work-stage'
import type { HqPlusWorkModel } from './hq-plus-work-view'

const mocks = vi.hoisted(() => ({ call: vi.fn(), openRecorded: vi.fn() }))
vi.mock('./use-hq-plus-data', () => ({ hqPlusCall: mocks.call }))
vi.mock('../hq/hq-open-chat-or-lead-live', () => ({ openRecordedChat: mocks.openRecorded }))

const KEY = 'orca-plus.hq-plus-tree-mode'
const POLL_MS = 15_000
const model: HqPlusWorkModel = { runs: [], closedActiveToday: [], loose: [] }

const record: HqWorkStageRecord = {
  id: 1,
  work: 'refunds',
  task: 'T1',
  stage: 'checking',
  by: 'agent',
  sessionId: 'old',
  at: 1000,
  evidence: null,
  partial: null,
  report: 'runs/refunds.md',
  ask: null,
  note: null
}
const facts: HqProgressFacts = {
  tasks: [
    {
      work: 'refunds',
      task: 'T1',
      current: record,
      stages: [record],
      report: 'runs/refunds.md',
      ask: null
    }
  ],
  works: [
    {
      key: 'refunds',
      title: 'Refunds',
      planPath: '/hq/runs/refunds-plan.md',
      state: 'going',
      stateWhy: '',
      chats: [],
      leads: [],
      tasks: [
        { id: 'T1', task: 'Refund', project: 'acme', sessionId: null, status: '', done: false }
      ]
    }
  ]
}
const session = (sessionId: string, more: Partial<HqLiveSession> = {}): HqLiveSession => ({
  sessionId,
  address: null,
  project: 'acme',
  workspace: 'acme',
  worktreeId: null,
  name: sessionId,
  state: 'closed',
  midTurn: false,
  lastActivityAt: 0,
  contextPct: null,
  ownerAt: null,
  onScreen: false,
  tabOpen: false,
  role: null,
  ...more
})

let treeMounts = 0
function Tree() {
  useEffect(() => {
    treeMounts += 1
  }, [])
  return <input aria-label="find" />
}

async function open(
  saved: string | null,
  sessions: HqLiveSession[] = [],
  listed: readonly string[] = []
) {
  if (saved !== null) {
    window.localStorage.setItem(KEY, saved)
  }
  // Why: the choice is read once per window; a fresh module is a fresh window.
  vi.resetModules()
  const { HqPlusTreeSwitch } = await import('./HqPlusTreeSwitch')
  const { useAppStore } = await import('@/store')
  // Why: Progress draws a task only under a project Orca has.
  useAppStore.setState({
    repos: [{ id: 'acme', displayName: 'acme', path: '/repos/acme', badgeColor: '', addedAt: 0 }]
  })
  const onOpenReport = vi.fn()
  const openListed = vi.fn((sessionId: string) => listed.includes(sessionId))
  await act(async () => {
    render(
      <main>
        <HqPlusTreeSwitch
          model={model}
          sessions={new Map(sessions.map((item) => [item.sessionId, item]))}
          links={{ links: [], continues: [] }}
          slugOf={() => null}
          shows={() => true}
          hqPath="/hq"
          now={2000}
          approves={0}
          onShowApproves={vi.fn()}
          openListed={openListed}
          onOpenReport={onOpenReport}
          onOpenLink={vi.fn()}
        >
          {(beside) => (
            <>
              <Tree />
              {beside?.goals.map(({ repoId }) => (
                <div key={repoId}>{beside.draw([repoId])}</div>
              ))}
            </>
          )}
        </HqPlusTreeSwitch>
      </main>
    )
  })
  return { onOpenReport, openListed }
}
const press = (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers()
  treeMounts = 0
  mocks.call.mockReset().mockResolvedValue({ ok: true, result: facts })
  mocks.openRecorded.mockReset().mockResolvedValue('chat')
})
afterEach(() => {
  cleanup()
  window.localStorage.clear()
  vi.useRealTimers()
})

it.each([null, 'metro', 'chats'])(
  'saved %s opens the chats and asks for no stages',
  async (saved) => {
    await open(saved)
    await wait(POLL_MS * 2)
    expect(screen.getByRole('button', { name: 'Chats', pressed: true })).toBeTruthy()
    expect(mocks.call).not.toHaveBeenCalled()
  }
)

it('keeps the tree, its search and each view’s scroll, and remembers the choice', async () => {
  await open(null)
  const column = screen.getByRole('main')
  const search = screen.getByLabelText<HTMLInputElement>('find')
  fireEvent.change(search, { target: { value: 'acme' } })
  column.scrollTop = 300
  await press('Progress')
  expect(column.scrollTop).toBe(0)
  expect(window.localStorage.getItem(KEY)).toBe('progress')
  column.scrollTop = 70
  await press('Chats')
  expect(column.scrollTop).toBe(300)
  expect(screen.getByLabelText<HTMLInputElement>('find')).toBe(search)
  expect(search.value).toBe('acme')
  expect(treeMounts).toBe(1)
  await press('Progress')
  expect(column.scrollTop).toBe(70)
})

it('a new record shows without a restart; nothing is asked after leaving', async () => {
  await open('progress')
  expect(screen.getByText('Refund')).toBeTruthy()
  const works: HqWorkStageRecord = { ...record, id: 2, stage: 'works', evidence: 'seen it live' }
  mocks.call.mockResolvedValue({
    ok: true,
    result: { ...facts, tasks: [{ ...facts.tasks[0], current: works, stages: [record, works] }] }
  })
  await wait(POLL_MS)
  expect(screen.getByRole('button', { name: 'Works: now here' })).toBeTruthy()
  await press('Chats')
  const asked = mocks.call.mock.calls.length
  await wait(POLL_MS * 3)
  expect(mocks.call).toHaveBeenCalledTimes(asked)
})

it('a point opens the recorded chat, not the one its work went on in, and names that one', async () => {
  await open('progress', [session('old', { handedOffTo: 'new' }), session('new')], ['new'])
  await press('Checking: now here')
  expect(mocks.openRecorded.mock.calls).toEqual([['old']])
  expect(screen.getByRole('status').textContent).toContain('“old” passed its work on to “new”')
  await press('Open “new”')
  expect(mocks.openRecorded).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('status')).toBeNull()
})

it('a chat that cannot be brought back is said, and a report pressed meanwhile stays', async () => {
  mocks.openRecorded.mockResolvedValueOnce('none')
  const { onOpenReport } = await open('progress')
  await press('Checking: now here')
  expect(screen.getByRole('status').textContent).toContain('Couldn’t open “Refund”')
  let finish = (_outcome: string): void => {}
  mocks.openRecorded.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    })
  )
  await press('Checking: now here')
  await press('Refund')
  await act(async () => finish('none'))
  expect(onOpenReport.mock.calls).toEqual([['runs/refunds.md']])
  expect(screen.queryByRole('status')).toBeNull()
})

it('a point with only the plan opens it by its path inside HQ', async () => {
  const { onOpenReport } = await open('progress')
  await press('Plan: done')
  expect(onOpenReport.mock.calls).toEqual([['runs/refunds-plan.md']])
})

it('a failed first read says why, and is not «no tasks»', async () => {
  mocks.call.mockResolvedValue({ ok: false, message: 'database is locked' })
  await open('progress')
  expect(screen.getByRole('alert').textContent).toContain('database is locked')
  expect(screen.queryByText('No tasks yet')).toBeNull()
})

it('a failed later read keeps the lines; an older host’s answer is an error too', async () => {
  await open('progress')
  mocks.call.mockResolvedValue({ ok: true, result: { tasks: [] } })
  await wait(POLL_MS)
  expect(screen.getByRole('alert').textContent).toMatch(/Not updated since .*needs an update/)
  expect(screen.getByText('Refund')).toBeTruthy()
})

const closedRow = (
  id: string,
  task: string
): HqProgressFacts['works'][number]['tasks'][number] => ({
  id,
  task,
  project: 'acme',
  sessionId: null,
  status: 'DONE',
  done: true,
  kept: true
})
const withRows = (...rows: ReturnType<typeof closedRow>[]): HqProgressFacts => ({
  ...facts,
  works: [{ ...facts.works[0], tasks: [...facts.works[0].tasks, ...rows] }]
})

it('Done names the task at the record on the screen, and the card goes only with the next read', async () => {
  await open('progress')
  const accepted: HqWorkStageRecord = { ...record, id: 2, stage: 'accepted', by: 'owner' }
  let write = (_reply: unknown): void => {}
  mocks.call.mockImplementation((method: string) =>
    method === 'hq.workDone'
      ? new Promise((resolve) => {
          write = resolve
        })
      : Promise.resolve({
          ok: true,
          result: {
            ...facts,
            tasks: [{ ...facts.tasks[0], current: accepted, stages: [record, accepted] }]
          }
        })
  )
  await press('Done, take off the screen: Refund')
  expect(mocks.call.mock.calls.at(-1)).toEqual([
    'hq.workDone',
    { tasks: [{ work: 'refunds', task: 'T1', seen: 1, shown: expect.stringContaining('"T1"') }] }
  ])
  expect(screen.getByRole('button', { name: 'Refund' })).toBeTruthy()
  await act(async () => write({ ok: true, result: { accepted: 1, changed: 0 } }))
  expect(screen.queryByRole('button', { name: 'Refund' })).toBeNull()
})

it('a Done that was not written leaves the card and says why', async () => {
  await open('progress')
  mocks.call.mockImplementation(async (method: string) =>
    method === 'hq.workDone'
      ? { ok: false, message: 'database is locked' }
      : { ok: true, result: facts }
  )
  await press('Done, take off the screen: Refund')
  expect(screen.getByRole('status').textContent).toContain('database is locked')
  expect(screen.getByRole('button', { name: 'Refund' })).toBeTruthy()
})

it('Done on the line of a plan accepts only the rows it showed; a row without a chat says so', async () => {
  mocks.call.mockResolvedValue({
    ok: true,
    result: withRows(closedRow('T2', 'Receipt'), closedRow('T3', 'Basket'))
  })
  await open('progress')
  await press('Refunds · Closed, waits for your Done: 2')
  await press('Receipt')
  expect(screen.getByRole('status').textContent).toContain('No chat is recorded for “Receipt”')
  mocks.call.mockClear()
  await press('Done for every task of this line: 2')
  expect(mocks.call.mock.calls[0]).toEqual([
    'hq.workDone',
    {
      tasks: [
        { work: 'refunds', task: 'T2', seen: null, shown: expect.stringContaining('"T2"') },
        { work: 'refunds', task: 'T3', seen: null, shown: expect.stringContaining('"T3"') }
      ]
    }
  ])
})
