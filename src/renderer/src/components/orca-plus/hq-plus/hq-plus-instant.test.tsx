// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { Toaster } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OUTGOING_APPROVAL_BELL_KIND } from '../../../../../shared/outgoing-approval/outgoing-approval-bell'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { hqPlusSettleKey, hqPlusWithSettled } from '../../../../../shared/hq-plus-settled'
import { hqPlusLook } from '../../../../../shared/hq-plus-kinds'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'

type Result = { ok: true } | { ok: false; message: string }
const mocks = vi.hoisted(() => ({
  reply: vi.fn<(card: unknown, text: string) => Promise<unknown>>(),
  send: vi.fn<(...args: unknown[]) => Promise<{ sent: boolean; sessionId: string | null }>>(),
  closeTab: vi.fn(() => true),
  permission: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  action: vi.fn(async () => true),
  bell: [] as unknown[],
  tabs: {} as Record<string, unknown[]>
}))
vi.mock('./hq-plus-actions', async (original) => ({
  ...(await original<object>()),
  replyOnHqPlusCard: mocks.reply,
  answerHqPlusPermission: mocks.permission
}))
vi.mock('../pulse-bell/pulse-bell-actions', async (original) => ({
  ...(await original<object>()),
  runPulseBellAction: mocks.action
}))
vi.mock('../pulse-bell/use-pulse-bell-inbox', () => ({ usePulseBellInbox: () => mocks.bell }))
vi.mock('../pulse-bell/hq-route-send', async (original) => ({
  ...(await original<object>()),
  sendHqRoutePromptTo: mocks.send
}))
vi.mock('../pulse-bell/HqRouteForm', () => ({ HqRouteForm: () => null }))
vi.mock('../pulse-bell/use-hq-route-leads', () => ({ useHqRouteLeads: () => [] }))
vi.mock('../pulse-bell/hq-intake-toasts', () => ({
  hqRouteTargetFor: () => ({
    kind: 'chat',
    chat: { sessionId: 'chat-1', worktreeId: 'wt', title: 'Acme' }
  })
}))
vi.mock('./hq-plus-take-record', () => ({ hqPlusTakeKey: () => 'k', recordHqPlusTake: vi.fn() }))
vi.mock('../hq/use-hq-spaces', () => ({
  useHqSpaces: () => ({ spaces: [], stripeOf: () => null }),
  hqSpaceStripeStyle: () => undefined
}))
vi.mock('../outgoing-approval/use-outgoing-approval-options', () => ({
  useOutgoingApprovalOptions: () => ({ move: null, threads: [] })
}))

import { useAppStore } from '@/store'
import { beginPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { HqChatItem } from '../hq/hq-chat-list'
import { syncOutgoingApprovalToasts } from '../outgoing-approval/outgoing-approval-toasts'
import { HqPlusCardView } from './HqPlusCard'
import { HqPlusTakePanel } from './HqPlusTakePanel'
import { dropDoubleClick, markHqCardSettling, useHqCardSettling } from './hq-card-settling'
import { TooltipProvider } from '@/components/ui/tooltip'
import { HQ_PERMISSION_JOURNAL_SOURCE } from '../../../../../shared/pulse-permission'
import { PulseBellButton } from '../pulse-bell/PulseBellButton'
import { closeHqPlusChat, useHqPlusOpenChats } from './hq-plus-close-chat'

function inboxItem(id: string, kind: string, refId: string): PulseInboxItem {
  return {
    id,
    kind,
    title: 'Approve an outgoing action',
    body: 'Slack · DM · acme\nHello Ann',
    urgency: 'urgent',
    refKind: kind,
    refId,
    actions: [],
    dedupeKey: null,
    createdAt: Date.now(),
    readAt: null,
    doneAt: null,
    doneAction: null
  }
}

function later<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (e: Error) => void
} {
  let resolve: (value: T) => void = () => {}
  let reject: (e: Error) => void = () => {}
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const decide = vi.fn<(...args: unknown[]) => Promise<boolean | undefined>>()

beforeEach(() => {
  vi.stubGlobal('api', {
    outgoingApproval: { decide },
    pulseBell: { closeIntake: vi.fn(async () => undefined) },
    hqProjects: { list: vi.fn(async () => ({ ok: true, pages: [] })) }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('an approved card leaves at once and comes back with the reason when it fails', async () => {
  const first = later<boolean>()
  decide.mockReturnValueOnce(first.promise)
  render(<Toaster />)
  const items = [inboxItem('approve-1', OUTGOING_APPROVAL_BELL_KIND, 'draft-1')]
  const shown = new Set<string>()
  await act(async () => syncOutgoingApprovalToasts(items, shown))
  const approve = await screen.findByRole('button', { name: 'Approve' })

  await act(async () => {
    fireEvent.click(approve)
    fireEvent.click(approve)
  })
  expect(shown.size).toBe(0)
  expect(decide).toHaveBeenCalledTimes(1)
  // The feed's row of the same card goes by the journal's id.
  const row = { kind: 'card', id: 'held', open: true, inbox: items[0] } as unknown as HqPlusCard
  const { result: held } = renderHook(() => useHqCardSettling())
  expect(hqPlusWithSettled([row], held.current.settling)[0]).toMatchObject({ open: false })
  // Why: a bell read that still has it open must not bring it back while main decides.
  await act(async () => syncOutgoingApprovalToasts(items, shown))
  expect(shown.size).toBe(0)

  await act(async () => first.reject(new Error('Slack is down')))
  expect(shown.has('approve-1')).toBe(true)
  expect((await screen.findAllByText('Slack is down')).length).toBeGreaterThan(0)

  // Approved for good: no stale read brings it back.
  decide.mockResolvedValueOnce(true)
  const again = (await screen.findAllByRole('button', { name: 'Approve' })).at(-1)
  await act(async () => fireEvent.click(again as HTMLElement))
  await act(async () => syncOutgoingApprovalToasts(items, shown))
  expect(decide).toHaveBeenCalledTimes(2)
  expect(shown.size).toBe(0)
})

function Feed({ card }: { card: HqPlusCard }): React.JSX.Element {
  const { settling, errors } = useHqCardSettling()
  return settling.has(hqPlusSettleKey(card)) ? (
    <p>feed without the card</p>
  ) : (
    <HqPlusCardView
      card={card}
      look={hqPlusLook(card)}
      flash={false}
      hqPath={null}
      hqWorktreeId={null}
      when="12:00"
      threadLabel={null}
      onThread={null}
      chat={null}
      onOpenChat={null}
      onOpenLink={() => {}}
      onOpenReport={() => {}}
      onNotNow={null}
      onChanged={() => {}}
      expanded
      onExpand={() => {}}
      onToWork={null}
      onSettling={(done, failure) => markHqCardSettling(hqPlusSettleKey(card), done, failure)}
      settleError={errors.get(hqPlusSettleKey(card)) ?? null}
    />
  )
}

it('a reply leaves the card at once and keeps its text when the chat refuses', async () => {
  const answer = later<Result>()
  mocks.reply.mockReturnValueOnce(answer.promise)
  const card = {
    kind: 'card',
    id: 'journal:1',
    type: 'move',
    open: true,
    at: Date.now(),
    room: null,
    project: 'acme',
    address: 'acme/main',
    sessionId: 'chat-1',
    title: 'Which one?',
    body: 'Which one?',
    done: null,
    entry: null,
    inbox: null,
    report: null
  } as unknown as HqPlusCard
  render(<Feed card={card} />)
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: 'take the second' } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  })
  expect(screen.getByText('feed without the card')).toBeTruthy()
  expect(mocks.reply).toHaveBeenCalledTimes(1)
  expect(mocks.reply.mock.calls[0]?.[1]).toBe('take the second')

  await act(async () => answer.resolve({ ok: false, message: 'The chat did not take it' }))
  expect(screen.getByText('The chat did not take it')).toBeTruthy()
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('take the second')

  // Sent again and taken: it stays off until the read, not back as unanswered.
  mocks.reply.mockResolvedValueOnce({ ok: true })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  })
  expect(screen.getByText('feed without the card')).toBeTruthy()
})

it('words to the drafting agent take the held card off at once and are kept when it fails', async () => {
  const told = later<boolean>()
  decide.mockReturnValueOnce(told.promise)
  const card = {
    kind: 'card',
    id: 'held-2',
    type: 'approve',
    open: true,
    at: Date.now(),
    room: null,
    project: 'acme',
    address: null,
    sessionId: null,
    title: 'Hello Ann',
    body: 'Hello Ann',
    done: null,
    entry: null,
    inbox: inboxItem('approve-2', OUTGOING_APPROVAL_BELL_KIND, 'draft-2'),
    report: null
  } as unknown as HqPlusCard
  render(<Feed card={card} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'make it shorter' } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Tell agent' }))
  })
  expect(screen.getByText('feed without the card')).toBeTruthy()
  expect(decide).toHaveBeenCalledWith('draft-2', 'rejected', undefined, { note: 'make it shorter' })

  await act(async () => told.reject(new Error('Already decided')))
  expect(screen.getAllByText('Already decided')).toHaveLength(1)
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('make it shorter')
})

it('a send to a chat closes the panel at once and a second click sends nothing', async () => {
  const taken = later<{ sent: boolean; sessionId: string | null }>()
  mocks.send.mockReturnValue(taken.promise)
  const item = inboxItem(
    'intake-1',
    'hq-intake',
    JSON.stringify({
      channel: 'C0ACME',
      ts: '1793000000.000100',
      threadTs: null,
      author: 'Ann',
      venue: 'channel',
      text: 'the page is broken',
      repoId: 'repo-1',
      at: Date.now()
    })
  )
  const onDelivered = vi.fn()
  const onSent = vi.fn(() => onDelivered)
  const panel = (
    <HqPlusTakePanel item={item} onSent={onSent} onChanged={() => {}} onCancel={() => {}} />
  )
  const { unmount } = render(panel)
  const words = (await screen.findByDisplayValue('the page is broken')) as HTMLTextAreaElement
  fireEvent.change(words, { target: { value: 'fix the page' } })
  const send = screen.getByRole('button', { name: /Send to the chat|Start a new chat/ })
  fireEvent.click(send)
  expect(onSent).toHaveBeenCalledTimes(1)
  expect(onSent).toHaveBeenCalledWith('chat-1')
  fireEvent.click(send)
  await act(async () => {})
  expect(onSent).toHaveBeenCalledTimes(1)
  expect(mocks.send).toHaveBeenCalledTimes(1)

  unmount()
  await act(async () => taken.resolve({ sent: false, sessionId: null }))
  expect(onDelivered).not.toHaveBeenCalled()
  render(panel)
  expect(await screen.findByDisplayValue('fix the page')).toBeTruthy()

  // Another chat than the picked one had taken it: that one is opened, once it says so.
  mocks.send.mockResolvedValueOnce({ sent: true, sessionId: 'chat-0' })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Send to the chat|Start a new chat/ }))
  })
  expect(onDelivered.mock.calls).toEqual([['chat-0']])
})

it('To work opened again reads the message anew unless the owner changed its words', async () => {
  const item = inboxItem(
    'intake-2',
    'hq-intake',
    JSON.stringify({
      channel: 'C0ACME',
      ts: '1793000001.000100',
      threadTs: '1793000000.000100',
      author: 'Ann',
      venue: 'channel',
      text: 'ship it',
      repoId: 'repo-1',
      at: Date.now()
    })
  )
  const bell = window.api.pulseBell
  const intakeThread = vi.fn()
  Object.assign(bell, { intakeThread })
  const says = (words: string) =>
    intakeThread.mockResolvedValueOnce({
      lines: [`Ann: ${words}`],
      links: [],
      read: ['1793000001.000100']
    })
  const panel = (
    <HqPlusTakePanel item={item} onSent={vi.fn()} onChanged={() => {}} onCancel={() => {}} />
  )
  says('ship it')
  const first = render(panel)
  await screen.findByDisplayValue('Ann: ship it')
  mocks.send.mockResolvedValueOnce({ sent: false, sessionId: null })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Send to the chat|Start a new chat/ }))
  })
  first.unmount()
  says('do not ship it')
  const second = render(panel)
  const words = await screen.findByDisplayValue('Ann: do not ship it')
  fireEvent.change(words, { target: { value: 'my own words' } })
  second.unmount()
  says('anything')
  render(panel)
  expect(await screen.findByDisplayValue('my own words')).toBeTruthy()
})

it('a closed chat leaves the list at once and is back in its place when main refuses', async () => {
  const tab = {
    id: 'tab-1',
    entityId: 'chat-1',
    contentType: 'agent-session',
    worktreeId: 'wt',
    executionHostId: 'local'
  }
  const chats = [
    { kind: 'chat', worktreeId: 'wt', tab: { ...tab, id: 'tab-0', entityId: 'chat-0' } },
    { kind: 'chat', worktreeId: 'wt', tab }
  ] as unknown as HqChatItem[]
  let answer: (outcome: string | null) => void = () => {}
  useAppStore.setState({
    unifiedTabsByWorktree: { wt: [tab] },
    closeUnifiedTab: () => {
      answer = beginPendingTab('tab-1', 'wt', 'chat-1', { kind: 'close' })
      return { closedTabId: 'tab-1' }
    }
  } as never)
  const { result } = renderHook(() => useHqPlusOpenChats(chats))
  const refused = vi.fn()
  act(() => void closeHqPlusChat(chats[1] as HqChatItem, refused))
  expect(result.current).toEqual([chats[0]])
  act(() => answer(null))
  expect(result.current).toEqual(chats)
  expect(refused).toHaveBeenCalledTimes(1)
})

it('the second click of a double click presses nothing on the card that slid into its place', () => {
  const send = vi.fn()
  render(
    <div onClickCapture={dropDoubleClick}>
      <button type="button" onClick={send}>
        Send
      </button>
    </div>
  )
  fireEvent.click(screen.getByRole('button'), { detail: 2 })
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button'), { detail: 1 })
  expect(send).toHaveBeenCalledTimes(1)
})

function chatCard(id: string, over: object = {}): HqPlusCard {
  return {
    kind: 'card',
    id,
    type: 'move',
    open: true,
    at: Date.now(),
    room: null,
    project: 'acme',
    address: 'acme/main',
    sessionId: 'chat-1',
    title: 'Which one?',
    body: 'Which one?',
    done: null,
    entry: null,
    inbox: null,
    report: null,
    ...over
  } as unknown as HqPlusCard
}
const NO_ANSWER = 'No confirmation yet — check the chat before sending again.'
const typed = (): string => (screen.getByRole('textbox') as HTMLTextAreaElement).value
const click = (name: string): Promise<void> =>
  act(async () => void fireEvent.click(screen.getAllByRole('button', { name }).at(-1) as Element))
const pass = (ms: number): Promise<void> => act(async () => void vi.advanceTimersByTime(ms))

it('an answer that never comes brings the card back without a second send', async () => {
  vi.useFakeTimers()
  const answer = later<Result>()
  mocks.reply.mockReturnValueOnce(answer.promise)
  render(<Feed card={chatCard('journal:late')} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'take the second' } })
  await click('Send')
  await pass(59_000)
  expect(screen.getByText('feed without the card')).toBeTruthy()

  await pass(2_000)
  expect(screen.getByText(NO_ANSWER)).toBeTruthy()
  expect(typed()).toBe('take the second')
  await click('Send')
  expect(mocks.reply).toHaveBeenCalledTimes(1)
  expect(screen.getByText(NO_ANSWER)).toBeTruthy()

  await act(async () => answer.resolve({ ok: true }))
  expect(screen.getByText('feed without the card')).toBeTruthy()
})

it('a refusal after the wait replaces the reason in the popup that came back', async () => {
  vi.useFakeTimers()
  const late = later<boolean>()
  decide.mockReturnValueOnce(late.promise)
  render(<Toaster />)
  const items = [inboxItem('approve-late', OUTGOING_APPROVAL_BELL_KIND, 'draft-late')]
  const shown = new Set<string>()
  await act(async () => syncOutgoingApprovalToasts(items, shown))
  await pass(1_000)
  await click('Approve')
  expect(shown.size).toBe(0)
  await pass(61_000)
  await pass(1_000)
  expect(shown.has('approve-late')).toBe(true)
  const popup = (): string => screen.getAllByRole('alertdialog').at(-1)?.textContent ?? ''
  expect(popup()).toContain(NO_ANSWER)

  await act(async () => late.reject(new Error('Slack is down')))
  expect(popup()).toContain('Slack is down')
  expect(popup()).not.toContain(NO_ANSWER)
})

it('a go-ahead still unanswered does not send its note a second time', async () => {
  vi.useFakeTimers()
  const answer = later<Result>()
  mocks.permission.mockReturnValueOnce(answer.promise)
  const card = chatCard('journal:permission-late', {
    type: 'approve',
    entry: { source: HQ_PERMISSION_JOURNAL_SOURCE, status: 'open', links: [] }
  })
  render(<Feed card={card} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'only on staging' } })
  await click('Approve')
  await pass(61_000)
  expect(typed()).toBe('only on staging')
  await click('Tell agent')
  await click('Reject')
  expect(mocks.permission).toHaveBeenCalledTimes(1)
  await act(async () => answer.resolve({ ok: true }))
})

it('an approval main did not confirm is not taken as decided', async () => {
  decide.mockResolvedValueOnce(undefined)
  render(<Toaster />)
  const items = [inboxItem('approve-web', OUTGOING_APPROVAL_BELL_KIND, 'draft-web')]
  const shown = new Set<string>()
  await act(async () => syncOutgoingApprovalToasts(items, shown))
  await screen.findAllByRole('button', { name: 'Approve' })
  await click('Approve')
  expect(decide).toHaveBeenCalledTimes(1)
  expect(shown.has('approve-web')).toBe(true)
})

it('a refused go-ahead comes back with the note as last typed', async () => {
  const answer = later<Result>()
  mocks.permission.mockReturnValueOnce(answer.promise)
  const card = chatCard('journal:permission', {
    type: 'approve',
    entry: { source: HQ_PERMISSION_JOURNAL_SOURCE, status: 'open', links: [] }
  })
  const { unmount } = render(<Feed card={card} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'only on staging' } })
  await click('Approve')
  expect(screen.getByText('feed without the card')).toBeTruthy()
  await act(async () => answer.resolve({ ok: false, message: 'Not saved' }))
  expect(typed()).toBe('only on staging')

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'only on Friday' } })
  unmount()
  render(<Feed card={card} />)
  expect(typed()).toBe('only on Friday')
})

it('a double click in the bell never presses the next row', async () => {
  vi.stubGlobal('api', { pulseBell: { markRead: vi.fn(async () => undefined) } })
  mocks.bell = [inboxItem('row-1', 'acme-note', 'r1'), inboxItem('row-2', 'acme-note', 'r2')]
  render(
    <TooltipProvider>
      <PulseBellButton />
    </TooltipProvider>
  )
  await click('Inbox')
  const next = screen.getAllByRole('button', { name: 'Done' })[1] as HTMLElement
  await act(async () => void fireEvent.click(next, { detail: 2 }))
  expect(mocks.action).not.toHaveBeenCalled()
  await act(async () => void fireEvent.click(next, { detail: 1 }))
  expect(mocks.action).toHaveBeenCalledTimes(1)
})

it('a close main never answers brings the chat back; a repeat joins the same close', async () => {
  vi.useFakeTimers()
  const tab = {
    id: 'tab-late',
    entityId: 'chat-late',
    contentType: 'agent-session',
    worktreeId: 'wt',
    executionHostId: 'local'
  }
  const chats = [{ kind: 'chat', worktreeId: 'wt', tab }] as unknown as HqChatItem[]
  const answer = beginPendingTab('tab-late', 'wt', 'chat-late', { kind: 'close' })
  useAppStore.setState({
    unifiedTabsByWorktree: { wt: [tab] },
    closeUnifiedTab: () => ({ closedTabId: 'tab-late' })
  } as never)
  const { result } = renderHook(() => useHqPlusOpenChats(chats))
  const back = vi.fn()
  act(() => void closeHqPlusChat(chats[0] as HqChatItem, back))
  expect(result.current).toEqual([])
  await pass(61_000)
  expect(result.current).toEqual(chats)
  act(() => void closeHqPlusChat(chats[0] as HqChatItem, back))
  expect(result.current).toEqual(chats)
  expect(back).not.toHaveBeenCalled()
  act(() => answer(null))
  expect(back).toHaveBeenCalledTimes(1)
})
