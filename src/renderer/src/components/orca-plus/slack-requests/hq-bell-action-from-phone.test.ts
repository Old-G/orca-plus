// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { runBellAction, runReportDecisions } from './use-hq-requests-from-phone'

const run = vi.hoisted(() => vi.fn(async () => true))
const launch = vi.hoisted(() => vi.fn(async () => {}))
const show = vi.hoisted(() => vi.fn(() => true))
const start = vi.hoisted(() => vi.fn())
const done = vi.fn()
vi.mock('../pulse-bell/pulse-bell-actions', () => ({
  runPulseBellAction: run,
  openPulseBellItemTarget: show
}))
vi.mock('@/app-shell/use-claude-handoff-offers', () => ({ launchClaudeHandoffOffer: launch }))
vi.mock('./hq-slack-request-actions', () => ({ runHqSlackRequestAction: vi.fn() }))
vi.mock('../hq/hq-ask-chat', () => ({ askHq: vi.fn(), startHqReportDecisions: start }))
vi.mock('../hq/hq-today-actions', () => ({ findHqWorktreeId: () => 'hq' }))
vi.mock('../pulse-bell/hq-route-reopen', () => ({ openHqRouteChat: vi.fn() }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({}) } }))

const REPORT = 'workspaces/acme/updates/x.md'
const items = [
  { id: 'answer', kind: 'hq-waiting-reply', refId: '{}', actions: [{ id: 'reply-skip' }] },
  { id: 'limit', kind: 'claude-chat-limit', refId: null, actions: [{ id: 'switch' }] },
  { id: 'asked', kind: 'agent-finished', refId: 'pane', actions: [{ id: 'open' }] },
  { id: 'report', kind: 'hq-report', refId: REPORT, actions: [] },
  { id: 'held', kind: 'outgoing-approval', refId: 'd1', actions: [{ id: 'approve' }] }
]

beforeEach(() => {
  run.mockClear()
  launch.mockClear()
  show.mockClear()
  start.mockReset()
  done.mockReset()
  vi.stubGlobal('api', { pulseBell: { list: async () => items, markDone: done } })
})

it('closes a waiting from the phone, and runs nothing a card of that kind does not offer', async () => {
  await runBellAction('answer', 'reply-close')
  expect(run).toHaveBeenCalledExactlyOnceWith(items[0], 'reply-close')
  run.mockClear()
  await runBellAction('limit', 'reply-close')
  await runBellAction('limit', 'handoff-keep')
  await runBellAction('answer', 'approve')
  await runBellAction('held', 'approve')
  expect(run).not.toHaveBeenCalled()
  expect(launch).not.toHaveBeenCalled()
})

it('«To chat» from the phone opens the chat and leaves the question open', async () => {
  await runBellAction('asked', 'to-chat')
  expect(show).toHaveBeenCalledExactlyOnceWith(items.find((item) => item.id === 'asked'))
  await runBellAction('limit', 'to-chat')
  await runBellAction('held', 'to-chat')
  expect(show).toHaveBeenCalledTimes(1)
  expect(run).not.toHaveBeenCalled()
  expect(done).not.toHaveBeenCalled()
})

it('a report closes only once its chat has the decisions, and a refusal is told', async () => {
  start.mockResolvedValue({ ok: false, message: 'no room' })
  expect(await runReportDecisions(REPORT, '1 yes')).toBe('no room')
  expect(done).not.toHaveBeenCalled()
  // The chat opened, but the words did not get into it.
  start.mockResolvedValue({ ok: true, delivered: Promise.resolve(false) })
  expect(await runReportDecisions(REPORT, '1 yes')).toMatch(/has not confirmed/)
  expect(done).not.toHaveBeenCalled()
  start.mockResolvedValue({ ok: true, delivered: Promise.resolve(true) })
  expect(await runReportDecisions(REPORT, '1 yes')).toBeNull()
  expect(start).toHaveBeenLastCalledWith('hq', { path: REPORT, folder: 'updates' }, '1 yes')
  expect(done).toHaveBeenCalledExactlyOnceWith('report', 'review')
  // The words are with the chat: told as a failure, they would be sent twice.
  done.mockRejectedValue(new Error('gone'))
  expect(await runReportDecisions(REPORT, '1 yes')).toBeNull()
})
