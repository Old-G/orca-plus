// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { runBellAction } from './use-hq-requests-from-phone'

const run = vi.hoisted(() => vi.fn(async () => true))
const launch = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../pulse-bell/pulse-bell-actions', () => ({ runPulseBellAction: run }))
vi.mock('@/app-shell/use-claude-handoff-offers', () => ({ launchClaudeHandoffOffer: launch }))
vi.mock('./hq-slack-request-actions', () => ({ runHqSlackRequestAction: vi.fn() }))
vi.mock('../hq/hq-ask-chat', () => ({ askHq: vi.fn(), startHqReportDecisions: vi.fn() }))
vi.mock('../hq/hq-today-actions', () => ({ findHqWorktreeId: vi.fn() }))
vi.mock('../pulse-bell/hq-route-reopen', () => ({ openHqRouteChat: vi.fn() }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({}) } }))

const items = [
  { id: 'answer', kind: 'hq-waiting-reply', refId: '{}', actions: [{ id: 'reply-skip' }] },
  { id: 'limit', kind: 'claude-chat-limit', refId: null, actions: [{ id: 'switch' }] },
  { id: 'held', kind: 'outgoing-approval', refId: 'd1', actions: [{ id: 'approve' }] }
]

beforeEach(() => {
  run.mockClear()
  launch.mockClear()
  vi.stubGlobal('api', { pulseBell: { list: async () => items } })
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
