// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqChatItem } from '../hq/hq-chat-list'

const chat = vi.hoisted(() => ({
  items: [] as { itemId: string; body: unknown; observedAt: number; agentId?: string }[],
  summary: undefined as unknown,
  reply: '',
  offline: false
}))
vi.mock('../hq/HqChatAvatar', () => ({ useHqChatTitle: (item: HqChatItem) => item.key }))
vi.mock('./use-hq-plus-chat-chip', () => ({
  useHqPlusChatChip: () => ({ chip: null, live: false, reply: chat.reply, waitingFor: null })
}))
vi.mock('./use-hq-plus-last-reply', () => ({ useHqPlusLeadSummary: () => chat.summary }))
vi.mock('@/components/native-chat/session/status/use-lead-summary', () => ({
  chatSessionRuntime: () => ({ kind: 'local' })
}))
vi.mock('@/runtime/native-chat/journal/structured-agent-session-journal-reads', () => ({
  readStructuredAgentSessionItem: async (_target: unknown, _session: string, id: string) =>
    chat.items.find((item) => item.itemId === id) ?? null
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: async () => {
    if (chat.offline) {
      throw new Error('offline')
    }
    // A history page holds long messages shortened.
    const items = chat.items.map((item) => ({
      ...item,
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'shortened' }] }
    }))
    return { ok: true, page: { items, hasOlder: false, window: { nextCursor: null } } }
  }
}))
vi.mock('../../native-chat/markdown/NativeChatMarkdown', () => ({
  NativeChatMarkdown: ({ content }: { content: string }) => <pre>{content}</pre>
}))

import { HqPlusWork, type HqPlusWorkActions } from './HqPlusWork'
import type { HqPlusWorkModel } from './hq-plus-work-view'

const AT = new Date().setHours(23, 11, 0, 0)
const MINUTE = 60_000
const say = (itemId: string, text: string, at: number) => ({
  itemId,
  observedAt: at,
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }], completedAt: at }
})
const lead = {
  key: 'lead',
  kind: 'chat',
  tab: { contentType: 'agent-session', entityId: 'lead' },
  group: 'quiet',
  projectName: 'store',
  repoId: 'store',
  sortAt: 0,
  placedAt: 0,
  card: null
} as unknown as HqChatItem
const model = {
  needsYou: [],
  closedActiveToday: [],
  runs: [
    {
      key: 'run',
      lead,
      leadSession: null,
      hub: lead,
      rows: [{ item: lead, depth: 0, children: 0 }],
      counts: { chats: 1, projects: 1, working: 0, needsYou: 0 }
    }
  ]
} as unknown as HqPlusWorkModel
const onOpen = vi.fn()
const actions: HqPlusWorkActions = {
  now: 0,
  picked: null,
  onOpen,
  onOpenClosed: vi.fn(),
  slugOf: () => 'store',
  colorOf: () => null,
  tileOf: () => ({ letters: 'ST', color: null }),
  colorOfProject: () => null,
  nameOf: () => null,
  waitOf: () => null
}
const board = () => <HqPlusWork model={model} actions={actions} board />
const settle = () => act(async () => new Promise((done) => setTimeout(done, 0)))

const SUMMARY = `Refunds are live.\n\n- the staging run is green\n- the load test runs ${'on '.repeat(80)}`
const FIRST = `Looked at the load test.\n\n1. it is slow ${'and slow '.repeat(60)}`
const SECOND = `The load test passed. ${'All green. '.repeat(40)}`

const pinned = (text: string, at: number) => ({
  itemId: 'summary',
  text: SUMMARY,
  newer: { at, text }
})

beforeEach(() => {
  for (const [side, height] of [
    ['clientHeight', () => 18],
    ['scrollHeight', (element: HTMLElement) => ((element.textContent ?? '').length > 60 ? 90 : 18)]
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, side, {
      configurable: true,
      get(this: HTMLElement) {
        return height(this)
      }
    })
  }
})
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight')
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight')
  onOpen.mockClear()
  chat.offline = false
})

it('a lead row opens its full summary and newest answer in place', async () => {
  chat.items = [
    say('summary', SUMMARY, AT - MINUTE),
    say('first', FIRST, AT),
    { ...say('child', 'A subagent of the lead is still reading.', AT), agentId: 'child' }
  ]
  chat.summary = pinned(FIRST.slice(0, 200), AT)
  chat.reply = FIRST
  const view = render(board())
  const root = view.container
  const toggle = () => root.querySelector<HTMLElement>('.hqw-whole')
  const parts = () =>
    [...root.querySelectorAll('.hqw-full section')].map((part) => [
      part.querySelector('.hqw-full-h')?.textContent,
      part.querySelector('pre')?.textContent
    ])

  // Folded: one line of the summary, one of the answer, neither labelled, and the button is no third line.
  expect(root.querySelector('.hqw-newer')?.textContent).toMatch(/^Looked at the load test\./)
  expect(root.querySelectorAll('.hqw-summary:not([data-alone]), .hqw-newer')).toHaveLength(2)
  expect(toggle()?.closest('.hqw-tr')).toBeNull()
  expect(toggle()?.textContent).toBe('Show all')
  expect(toggle()?.getAttribute('aria-expanded')).toBe('false')

  fireEvent.click(toggle()!)
  await settle()
  const both = [
    ['Summary · 23:10', SUMMARY.trim()],
    ['New · 23:11', FIRST.trim()]
  ]
  expect(parts()).toEqual(both)
  expect(root.querySelector('.hqw-summary')).toBeNull()
  expect(toggle()?.textContent).toBe('Show less')
  expect(onOpen).not.toHaveBeenCalled()

  // A refresh that remounts the row keeps it open; a newer answer replaces the old one when it is read.
  view.unmount()
  const again = render(board())
  expect(again.container.querySelectorAll('.hqw-full section')).toHaveLength(2)
  chat.items.push(say('second', SECOND, AT + MINUTE))
  chat.summary = pinned(SECOND.slice(0, 200), AT + MINUTE)
  chat.reply = SECOND
  again.rerender(board())
  const now = () => [...again.container.querySelectorAll('.hqw-full pre')].map((p) => p.textContent)
  expect(now()).toEqual([SUMMARY.trim(), FIRST.trim()])
  await settle()
  expect(now()).toEqual([SUMMARY.trim(), SECOND.trim()])

  fireEvent.click(again.container.querySelector('.hqw-whole')!)
  expect(again.container.querySelector('.hqw-full')).toBeNull()
  cleanup()

  // No summary: two lines of the last answer. Unreadable: what the board holds, and it says so.
  chat.summary = undefined
  chat.offline = true
  const alone = render(board()).container
  expect(alone.querySelector('.hqw-summary')?.hasAttribute('data-alone')).toBe(true)
  fireEvent.click(alone.querySelector('.hqw-whole')!)
  await settle()
  expect(alone.querySelector('.hqw-full pre')?.textContent).toContain('The load test passed.')
  expect(alone.querySelector('.hqw-full [role="status"]')).not.toBeNull()
  fireEvent.click(alone.querySelector('.hqw-whole')!)
  cleanup()

  // A text that fits needs no button.
  chat.reply = 'Done.'
  expect(render(board()).container.querySelector('.hqw-whole')).toBeNull()

  // «Your move» under the lead: one line of the summary, and the answer it hides is behind the button.
  cleanup()
  chat.offline = false
  chat.summary = {
    itemId: 'summary',
    text: 'Two of three done.',
    newer: { at: AT, text: 'Ready.' }
  }
  chat.reply = 'Ready.'
  Object.assign(lead, { group: 'needs', card: { askSummary: 'Which rate goes first?' } })
  const asked = render(board()).container
  Object.assign(lead, { group: 'quiet', card: null })
  expect(
    [...asked.querySelectorAll('.hqw-detail')].map((line) => [
      line.textContent,
      line.hasAttribute('data-alone')
    ])
  ).toEqual([
    ['Two of three done.', false],
    ['Your move · Which rate goes first?', false]
  ])
  expect(asked.querySelector('.hqw-whole')).not.toBeNull()

  const css = readFileSync(join(__dirname, 'hq-plus-board.css'), 'utf8')
  const clamp = (selector: string) =>
    css.split(`${selector} {`)[1]?.match(/-webkit-line-clamp: (\d)/)?.[1]
  expect(clamp('.hqw-under .hqw-newer')).toBe('1')
  expect(clamp('.hqw-summary[data-alone]')).toBe('2')
  expect(clamp('.hqw-under > .hqw-ask')).toBe('2')
})

it('the lines under a lead sit in one small tight block', () => {
  chat.summary = pinned(FIRST.slice(0, 200), AT)
  chat.reply = FIRST
  const row = render(board()).container.querySelector('button.hqw-tr')!
  const blocks = row.querySelectorAll('.hqw-under')
  expect(blocks).toHaveLength(1)
  expect(blocks[0].parentElement).toBe(row)
  expect(blocks[0].querySelectorAll('.hqw-summary, .hqw-newer')).toHaveLength(2)
  expect(row.querySelectorAll('.hqw-detail')).toHaveLength(2)
  cleanup()

  Object.assign(lead, { group: 'needs', card: { askSummary: 'Which rate goes first?' } })
  const asked = render(board()).container
  Object.assign(lead, { group: 'quiet', card: null })
  expect(asked.querySelectorAll('.hqw-under .hqw-summary, .hqw-under .hqw-ask')).toHaveLength(2)

  const css = readFileSync(join(__dirname, 'hq-plus-board.css'), 'utf8')
  const rule = (selector: string) => css.split(`${selector} {`)[1]?.split('}')[0] ?? ''
  expect(rule('.hqw-tr > .hqw-under')).toMatch(/font-size: 11\.5px;\s+line-height: 16px;/)
  for (const line of ['.hqw-under .hqw-newer', '.hqw-under > .hqw-ask']) {
    expect(rule(line)).not.toMatch(/font-size|line-height|margin|padding/)
  }
})

it('a lead row opens and closes with one height motion', async () => {
  // happy-dom runs no CSS motion: each box reports one that the test ends, or drops when the row turns back.
  let motions: PromiseWithResolvers<void>[] = []
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
    configurable: true,
    value: () => {
      const motion = Promise.withResolvers<void>()
      motions.push(motion)
      return [{ finished: motion.promise }]
    }
  })
  try {
    chat.items = [say('summary', SUMMARY, AT - MINUTE), say('first', FIRST, AT)]
    chat.summary = pinned(FIRST.slice(0, 200), AT)
    chat.reply = FIRST
    const root = render(board()).container
    const toggle = root.querySelector<HTMLElement>('.hqw-whole')!
    // [open, moving, hidden from the keyboard and a reader] of the lines' box and of the whole text's.
    const box = (inside: string) => {
      const found = root.querySelector(inside)?.closest('.hqw-fold')
      return (
        found && [
          found.getAttribute('data-open') === 'true',
          found.hasAttribute('data-moving'),
          found.hasAttribute('inert')
        ]
      )
    }
    const boxes = () => [box('.hqw-summary') ?? null, box('.hqw-full') ?? null]
    const end = async () => {
      motions.forEach((motion) => motion.resolve())
      motions = []
      await settle()
    }
    toggle.focus()
    fireEvent.click(toggle)
    // Nothing moves while the text is read.
    expect(boxes()).toEqual([[true, false, false], null])
    await settle()
    const opening = [
      [false, true, true],
      [true, true, false]
    ]
    const closing = [
      [true, true, false],
      [false, true, true]
    ]
    expect(boxes()).toEqual(opening)

    // A quick second press turns the same two boxes round; the way it left does not end the new one.
    const whole = root.querySelector('.hqw-full')
    const left = motions
    motions = []
    fireEvent.click(toggle)
    expect(boxes()).toEqual(closing)
    expect(root.querySelector('.hqw-full')).toBe(whole)
    left.forEach((motion) => motion.reject(new Error('cancelled')))
    await settle()
    expect(boxes()).toEqual(closing)
    // And a third press, at once: the text is at hand, so it does not wait for the read.
    fireEvent.click(toggle)
    expect(boxes()).toEqual(opening)
    await settle()
    motions = []
    fireEvent.click(toggle)
    expect(boxes()).toEqual(closing)
    await end()
    expect(boxes()).toEqual([[true, false, false], null])

    fireEvent.click(toggle)
    await settle()
    await end()
    expect(boxes()).toEqual([null, [true, false, false]])
    expect(document.activeElement).toBe(toggle)
    fireEvent.click(toggle)
    expect(boxes()).toEqual(closing)
    expect(root.querySelector('.hqw-full pre')?.textContent).toBe(SUMMARY.trim())
    await end()
    expect(boxes()).toEqual([[true, false, false], null])
    expect(root.querySelector('.hqw-whole')).toBe(toggle)
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations')
  }
})
