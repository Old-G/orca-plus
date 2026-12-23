import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hqChatPaneOf, hqChatQuery } from '../navigation/hq-chat-route'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import { useHqChatFocus, type HqChatFocus } from './use-hq-chat-focus'

const LEAF = 'f47ac10b-58cc-4372-a567-0e02b2c3d479'
const terminal = (id: string): MobileSessionTab => ({
  type: 'terminal',
  id: `${id}::${LEAF}`,
  title: id,
  parentTabId: id,
  leafId: LEAF,
  status: 'ready',
  terminal: `${id}-term`,
  isActive: false
})
const chat = terminal('chat')
const neighbour = terminal('neighbour')
const tapped = hqChatPaneOf(
  Object.fromEntries(new URLSearchParams(hqChatQuery(`chat:${LEAF}`))) as Record<string, string>
)

let tree: ReactTestRenderer | null = null
let focus: HqChatFocus | null = null
const leave = vi.fn()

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
    connected: true,
    worktreeMissing: false,
    opening: false,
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
  vi.useRealTimers()
})

it('a chat tapped in HQ+ shows only that chat and one Back returns to HQ+', async () => {
  expect(render(tapped, [neighbour, chat], neighbour)).toBe('loading')
  expect(render(tapped, [neighbour, chat], chat)).toBe('chat')

  // Closing it moves to the neighbour before the host answers; that neighbour stays covered.
  const answer = Promise.withResolvers<boolean>()
  let closed: Promise<boolean> | undefined
  act(() => {
    closed = focus?.closeTab(chat, () => answer.promise)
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
    await focus?.closeTab(chat, async () => false)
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
