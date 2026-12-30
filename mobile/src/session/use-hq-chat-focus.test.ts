import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hqChatPaneOf, hqChatQuery } from '../navigation/hq-chat-route'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import { useHqChatFocus, type HqChatAsk, type HqChatFocus } from './use-hq-chat-focus'

const LEAF = 'f47ac10b-58cc-4372-a567-0e02b2c3d479'
const terminal = (id: string, leafId: string): MobileSessionTab => ({
  type: 'terminal',
  id: `${id}::${leafId}`,
  title: id,
  parentTabId: id,
  leafId,
  status: 'ready',
  terminal: `${id}-term`,
  isActive: false
})
const chat = terminal('chat', LEAF)
const neighbour = terminal('neighbour', 'a3bb189e-8bf9-4888-9912-ace4e6543002')
const tapped = hqChatPaneOf(
  Object.fromEntries(new URLSearchParams(hqChatQuery(`chat:${LEAF}`))) as Record<string, string>
)

let tree: ReactTestRenderer | null = null
let focus: HqChatFocus | null = null
const leave = vi.fn()
const reopen = vi.fn()
let ask: HqChatAsk = 'answered'
let connected = true

// One mounted hook whose arguments change, as the session screen's do.
type Shown = [string | null, MobileSessionTab[], MobileSessionTab]
let shown: Shown
function Screen() {
  const [paneKey, sessionTabs, active] = shown
  focus = useHqChatFocus({
    paneKey,
    sessionTabs,
    activeSessionTabId: active.id,
    tabsLoaded: true,
    connected,
    worktreeMissing: false,
    ask,
    reopen,
    leave
  })
  return null
}
function render(...next: Shown) {
  shown = next
  act(() => {
    if (tree) {
      tree.update(createElement(Screen))
    } else {
      tree = create(createElement(Screen))
    }
  })
  return focus?.view
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  leave.mockClear()
  reopen.mockClear()
  ask = 'answered'
  connected = true
  vi.useRealTimers()
})

it('a chat tapped in HQ+ shows only that chat and one Back returns to HQ+', async () => {
  expect(render(tapped, [neighbour, chat], neighbour)).toBe('loading')
  expect(render(tapped, [neighbour, chat], chat)).toBe('chat')

  // Closing it moves to the neighbour before the host answers; that neighbour stays covered.
  const answer = Promise.withResolvers<boolean>()
  let closed: Promise<boolean> | undefined
  act(() => {
    closed = focus?.closeTab(chat, () => answer.promise, true)
  })
  expect(render(tapped, [neighbour], neighbour)).toBe('loading')
  expect(leave).not.toHaveBeenCalled()
  await act(async () => {
    answer.resolve(true)
    await closed
  })
  expect(leave).toHaveBeenCalledTimes(1)
  expect(render(tapped, [neighbour], neighbour)).not.toBe('chat')
})

it('a chat the Mac refused to close stays on the screen', async () => {
  render(tapped, [neighbour, chat], chat)
  await act(async () => {
    await focus?.closeTab(chat, async () => false, true)
  })
  expect(leave).not.toHaveBeenCalled()
  expect(render(tapped, [neighbour, chat], chat)).toBe('chat')
})

it('a chat opened outside HQ+ keeps the workspace tabs', () => {
  expect(hqChatPaneOf({ hqPane: `chat:${LEAF}` })).toBeNull()
  render(null, [neighbour, chat], neighbour)
  expect(focus).toBeNull()
})

it('a closed chat tapped in HQ+ says so instead of showing another tab', () => {
  expect(render(tapped, [neighbour], neighbour)).toBe('loading')
  act(() => {
    vi.advanceTimersByTime(2_000)
  })
  expect(focus?.view).toBe('gone')
  // It comes back once the Mac lists the chat after all.
  expect(render(tapped, [neighbour, chat], chat)).toBe('chat')
})

const wait = () =>
  act(() => {
    vi.advanceTimersByTime(2_000)
  })

it('an open the Mac never answered is asked for again and is not called closed', () => {
  ask = 'dropped'
  render(tapped, [neighbour], neighbour)
  wait()
  expect(reopen.mock.calls).toEqual([[null]])
  wait()
  expect(reopen).toHaveBeenCalledTimes(1)
  expect(focus?.view).toBe('loading')

  // A new connection earns another ask.
  connected = false
  render(tapped, [neighbour], neighbour)
  connected = true
  render(tapped, [neighbour], neighbour)
  wait()
  expect(reopen).toHaveBeenCalledTimes(2)

  ask = 'answered'
  render(tapped, [neighbour], neighbour)
  wait()
  expect(focus?.view).toBe('gone')
})

it('a linked chat closed on the Mac brings the tapped chat back', () => {
  const linked = terminal('linked', '0b0f3a6e-52d1-4c07-9a43-7d1f2c5e8b90')
  render(tapped, [neighbour, chat, linked], chat)
  expect(render(tapped, [neighbour, chat, linked], linked)).toBe('chat')
  expect(render(tapped, [neighbour, chat], neighbour)).toBe('loading')
  wait()
  expect(reopen.mock.calls).toEqual([[chat]])
})

it('continuing a terminal in chat stays on the screen and shows the new chat', async () => {
  render(tapped, [neighbour, chat], chat)
  const answer = Promise.withResolvers<boolean>()
  let closed: Promise<boolean> | undefined
  act(() => {
    closed = focus?.closeTab(chat, () => answer.promise, false)
  })
  ask = 'asking'
  expect(render(tapped, [neighbour, chat], neighbour)).toBe('loading')
  await act(async () => {
    answer.resolve(true)
    await closed
  })
  expect(render(tapped, [neighbour], neighbour)).toBe('loading')
  expect(leave).not.toHaveBeenCalled()

  const next = terminal('next', LEAF)
  expect(render(`next:${LEAF}`, [neighbour, next], next)).toBe('chat')
})

it('a chat that left the list and came back never shows the tab active meanwhile', () => {
  expect(render(tapped, [neighbour, chat], chat)).toBe('chat')
  expect(render(tapped, [neighbour], neighbour)).toBe('loading')
  expect(render(tapped, [neighbour, chat], neighbour)).toBe('loading')
  expect(render(tapped, [neighbour, chat], chat)).toBe('chat')
})
