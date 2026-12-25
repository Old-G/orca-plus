// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { answerHqCardOnce } from '../hq-plus/hq-card-settling'
import { runBellAction, runPhonePress, runReportDecisions } from './use-hq-requests-from-phone'

const run = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true))
const launch = vi.hoisted(() => vi.fn(async (): Promise<string | null> => null))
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
  { id: 'keys', kind: 'keychain-lockout', refId: null, actions: [{ id: 'restart' }] },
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
  expect(await runBellAction('answer', 'reply-close')).toBeNull()
  expect(run).toHaveBeenCalledExactlyOnceWith(items[0], 'reply-close', expect.anything())
  run.mockClear()
  expect(await runBellAction('limit', 'reply-close')).toMatch(/no such button/)
  expect(await runBellAction('limit', 'handoff-keep')).toMatch(/no such button/)
  expect(await runBellAction('answer', 'approve')).toMatch(/no such button/)
  expect(await runBellAction('held', 'approve')).toMatch(/on your Mac/)
  expect(await runBellAction('gone', 'open')).toMatch(/already closed/)
  expect(run).not.toHaveBeenCalled()
  expect(launch).not.toHaveBeenCalled()
})

it('«To chat» from the phone opens the chat and leaves the question open', async () => {
  expect(await runBellAction('asked', 'to-chat')).toBeNull()
  expect(show).toHaveBeenCalledExactlyOnceWith(items.find((item) => item.id === 'asked'))
  expect(await runBellAction('limit', 'to-chat')).toMatch(/no chat/)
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

const bell = (itemId: string, actionId: string) =>
  runPhonePress({ key: `inbox:${itemId}`, press: { kind: 'bell', itemId, actionId } })

it('a press that did not go through says why, and one the Mac is answering runs nothing', async () => {
  run.mockResolvedValueOnce(false)
  expect(await bell('limit', 'switch')).toMatch(/did not go through/)
  run.mockImplementationOnce(async (_item, _action, place) => {
    Object(place).say('no room')
    return false
  })
  expect(await bell('limit', 'switch')).toBe('no room')
  run.mockClear()
  let finish = (): void => {}
  const onMac = answerHqCardOnce(
    'inbox:limit',
    () => new Promise((resolve) => (finish = () => resolve({ ok: true })))
  )
  expect(await bell('limit', 'switch')).toMatch(/already/)
  expect(run).not.toHaveBeenCalled()
  finish()
  await onMac
  expect(await bell('limit', 'switch')).toBeNull()
})

it('a restart is told to the phone before the app goes down', async () => {
  vi.useFakeTimers()
  try {
    expect(await bell('keys', 'restart')).toBeNull()
    expect(run).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(run).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})
