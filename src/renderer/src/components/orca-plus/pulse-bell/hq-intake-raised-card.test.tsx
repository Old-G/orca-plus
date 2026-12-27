// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import { hqJoinDm } from '../../../../../shared/hq-dm-burst-parts'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'

const mocks = vi.hoisted(() => ({
  custom: vi.fn(),
  dismiss: vi.fn(),
  inbox: [] as unknown[]
}))
vi.mock('sonner', () => ({
  toast: { custom: mocks.custom, dismiss: mocks.dismiss, error: vi.fn(), success: vi.fn() }
}))
vi.mock('./use-pulse-bell-inbox', () => ({ usePulseBellInbox: () => mocks.inbox }))
vi.mock('./HqRouteForm', () => ({
  HqRouteForm: (props: { note: string; onNoteChange: (note: string) => void }) => (
    <input
      aria-label="note"
      value={props.note}
      onChange={(event) => props.onNoteChange(event.target.value)}
    />
  )
}))

const AT = 1_800_000_000_000
const MINUTE = 60_000
const line = (n: number, text: string, joined?: true): HqIntake & { joined?: true } => ({
  channel: 'D100',
  ts: `${(AT + n * MINUTE) / 1000}.000100`,
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text,
  links: [],
  files: [],
  permalink: null,
  at: AT + n * MINUTE,
  via: 'mention',
  directRequest: true,
  repoId: null,
  project: null,
  summary: '',
  ...(joined ? { joined } : {})
})
// Longer than a row's short body, so a cut one would lose what joined it.
const first = line(
  0,
  `${'The box is blue. '.repeat(20)}Can you check the label?\nIt is on the list\nof the store\nfor May`
)
const raisedIntake = hqJoinDm([first, line(50, 'Please also send the box to the store?', true)])

function row(id: string, intake: HqIntake, over: Partial<PulseInboxItem> = {}): PulseInboxItem {
  const bell = hqIntakeBellItem(intake)
  return {
    id,
    kind: HQ_INTAKE_KIND,
    title: bell.title,
    body: bell.body ?? null,
    urgency: 'urgent',
    refKind: bell.refKind ?? null,
    refId: bell.refId ?? null,
    actions: [],
    dedupeKey: `slack:${id}`,
    createdAt: AT,
    readAt: null,
    doneAt: null,
    doneAction: null,
    ...over
  }
}
const raisedAt = AT + 51 * MINUTE
const raised = (id: string, over: Partial<PulseInboxItem> = {}): PulseInboxItem =>
  row(id, raisedIntake, { createdAt: raisedAt, ...over })

/** What the last pop of the card draws. */
const drawLast = (): void => {
  const draw = mocks.custom.mock.calls.at(-1)![0] as () => React.JSX.Element
  render(draw())
}

let sync: (items: readonly PulseInboxItem[]) => void
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: raisedAt + MINUTE })
  vi.resetModules()
  mocks.custom.mockReset()
  mocks.dismiss.mockReset()
  Reflect.set(window, 'api', {
    runtime: { call: vi.fn(async () => ({ ok: true, result: { hints: {} } })) },
    pulseBell: { markRead: vi.fn(async () => {}) }
  })
  sync = (await import('./hq-intake-toasts')).syncHqIntakeToasts
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Reflect.deleteProperty(window, 'api')
})

it('a card seen and put away pops again on a new request, once', () => {
  sync([row('a', first, { readAt: AT })])
  expect(mocks.custom).not.toHaveBeenCalled()
  sync([raised('a')])
  sync([raised('a')])
  expect(mocks.custom).toHaveBeenCalledTimes(1)
})

it('a card on screen is drawn anew under its own id, though its page already marked it read', () => {
  sync([row('a', first), row('b', first), row('c', first)])
  expect(mocks.custom).toHaveBeenCalledTimes(3)
  sync([raised('a', { readAt: raisedAt }), row('b', first), row('c', first)])
  expect(mocks.custom).toHaveBeenCalledTimes(4)
  expect(mocks.custom.mock.calls[3][1].id).toBe(mocks.custom.mock.calls[0][1].id)
})

it('small talk, which moves no time, does not pop the card', () => {
  sync([row('a', first)])
  sync([row('a', hqJoinDm([first, line(50, 'thanks', true)]))])
  expect(mocks.custom).toHaveBeenCalledTimes(1)
})

it('the popup shows the whole text and the time of the new request', () => {
  sync([raised('a')])
  drawLast()
  const text = screen.getByText(/send the box to the store/)
  expect(text.className).not.toContain('line-clamp')
  expect(screen.getByRole('alertdialog').textContent).toContain('2m')
  expect(screen.getByRole('alertdialog').textContent).not.toContain('52m')
})

it('the Router card shows the whole text and the time of the new request', async () => {
  const { HqPlusRouterCardView } = await import('../hq-plus/HqPlusRouterCard')
  const { container } = render(
    <HqPlusRouterCardView
      card={{ item: raised('a'), intake: raisedIntake }}
      now={raisedAt + MINUTE}
      onTake={vi.fn()}
    />
  )
  expect(container.querySelector('.hqr-q')?.getAttribute('data-pile')).toBe('true')
  expect(container.querySelector('.hqr-from')?.textContent).toContain('2m')
})

it('the bell shows the whole raised card: opening the bell marks it read', async () => {
  const { PulseBellButton } = await import('./PulseBellButton')
  mocks.inbox = [raised('a')]
  const { TooltipProvider } = await import('@/components/ui/tooltip')
  render(
    <TooltipProvider>
      <PulseBellButton />
    </TooltipProvider>
  )
  fireEvent.click(screen.getAllByRole('button')[0])
  const text = await screen.findByText(/send the box to the store/)
  expect(text.className).not.toContain('line-clamp')
  expect(text.className).toContain('overflow-y-auto')
})

it('a card lifted on screen keeps the note he is typing', async () => {
  sync([row('a', first)])
  const draw = (): React.JSX.Element =>
    (mocks.custom.mock.calls.at(-1)![0] as (id: string) => React.JSX.Element)('a')
  const { rerender } = render(draw())
  fireEvent.change(screen.getByLabelText('note'), { target: { value: 'half a tho' } })
  sync([raised('a')])
  rerender(draw())
  expect(screen.getByText(/send the box to the store/)).toBeTruthy()
  expect(screen.getByLabelText<HTMLInputElement>('note').value).toBe('half a tho')
})

it('the scroll box of a card on screen goes to the request that just came', () => {
  const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(900)
  sync([row('a', first)])
  const draw = (): React.JSX.Element =>
    (mocks.custom.mock.calls.at(-1)![0] as (id: string) => React.JSX.Element)('a')
  const { rerender } = render(draw())
  expect(screen.getByText(/check the label/).scrollTop).toBe(0)
  sync([raised('a')])
  rerender(draw())
  expect(screen.getByText(/send the box to the store/).scrollTop).toBe(900)
  height.mockRestore()
})

it('the popup of a card that offers a closed chat sends nothing, to no other chat either', async () => {
  const sendToChat = vi.fn()
  Object.assign(window.api.pulseBell, { sendToChat, list: vi.fn(async () => []) })
  const { useAppStore } = await import('@/store')
  useAppStore.setState({
    repos: [{ id: 'repo', displayName: 'Acme' }],
    worktreesByRepo: { repo: [{ id: 'repo::/w', isMainWorktree: true }] },
    unifiedTabsByWorktree: {
      'repo::/w': [
        { id: 't', contentType: 'agent-session', agentSessionAgent: 'claude', entityId: 'open' }
      ]
    }
  } as never)
  const route: HqIntake['route'] = {
    target: 'closed',
    targetTitle: 'Ann export',
    repoId: 'repo',
    worktreeId: 'repo::/w',
    project: null,
    level: 'worker',
    how: 'anchor',
    why: 'It asked in this thread',
    auto: false,
    reopen: true,
    alternatives: [],
    confidence: null,
    model: null
  }
  sync([row('a', { ...first, repoId: 'repo', route })])
  drawLast()
  fireEvent.click(screen.getByRole('button', { name: 'Send to chat' }))
  const { toast } = await import('sonner')
  expect(toast.error).toHaveBeenCalledWith('Pick a project and a chat first')
  expect(sendToChat).not.toHaveBeenCalled()
})
