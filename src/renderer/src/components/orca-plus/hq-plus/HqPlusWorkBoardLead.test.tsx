// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LeadSummary } from '../../../../../shared/agent-session/requests/lead-summary-pin'
import type { HqChatItem } from '../hq/hq-chat-list'

const chats = vi.hoisted(() => ({
  reply: {} as Record<string, string>,
  waitingFor: {} as Record<string, string>,
  summary: {} as Record<string, LeadSummary>
}))
vi.mock('../hq/HqChatAvatar', () => ({ useHqChatTitle: (item: HqChatItem) => item.key }))
vi.mock('./use-hq-plus-chat-chip', () => ({
  useHqPlusChatChip: (item: HqChatItem) => ({
    chip: null,
    live: false,
    reply: chats.reply[item.key] ?? null,
    waitingFor: chats.waitingFor[item.key] ?? null
  })
}))
vi.mock('./use-hq-plus-last-reply', () => ({
  useHqPlusLeadSummary: (sessionId: string | null) =>
    sessionId ? chats.summary[sessionId] : undefined
}))

import { HqPlusWork, type HqPlusWorkActions } from './HqPlusWork'
import type { HqPlusWorkModel } from './hq-plus-work-view'

const chat = (key: string): HqChatItem =>
  ({
    key,
    kind: 'chat',
    tab: { contentType: 'agent-session', entityId: key },
    group: 'quiet',
    projectName: 'store',
    repoId: 'store',
    sortAt: 0,
    placedAt: 0,
    card: null
  }) as unknown as HqChatItem

const lead = chat('lead')
const worker = chat('worker')
const model = {
  needsYou: [],
  closedActiveToday: [],
  runs: [
    {
      key: 'run',
      lead,
      leadSession: null,
      hub: lead,
      rows: [
        { item: lead, depth: 0, children: 1 },
        { item: worker, depth: 1, children: 0 }
      ],
      counts: { chats: 2, projects: 1, working: 0, needsYou: 0 }
    }
  ]
} as unknown as HqPlusWorkModel

function board(waitOf: HqPlusWorkActions['waitOf'] = () => null): HTMLElement {
  const actions: HqPlusWorkActions = {
    now: 0,
    picked: null,
    onOpen: vi.fn(),
    onOpenClosed: vi.fn(),
    slugOf: () => 'store',
    colorOf: () => null,
    tileOf: () => ({ letters: 'ST', color: null }),
    colorOfProject: () => null,
    nameOf: () => null,
    waitOf
  }
  return render(<HqPlusWork model={model} actions={actions} />).container
}

const STATUS = [
  'Refunds are live, please try one.',
  '',
  '- **Checked.** The staging run is green.',
  '',
  '---',
  '',
  '**LEAD · Checkout without extra steps** · 18:38',
  '',
  '**Going**',
  '- `S5` the load test'
].join('\n')
afterEach(() => {
  cleanup()
  chats.reply = {}
  chats.waitingFor = {}
  chats.summary = {}
})

it('a board row shows no chat text and no Show all', () => {
  chats.reply = { lead: STATUS, worker: 'Pushed the fix.' }
  chats.summary.lead = {
    itemId: 'summary',
    text: STATUS,
    newer: { at: 0, text: 'That is the same **load test**.' }
  }
  lead.group = 'needs'
  lead.card = { askSummary: 'Which rate goes first?' } as HqChatItem['card']
  const root = board()
  lead.group = 'quiet'
  lead.card = null
  const rows = [...root.querySelectorAll('.hqw-row')]
  expect(rows.map((row) => row.querySelector('.hqw-tt')?.textContent)).toEqual(['lead', 'worker'])
  expect(rows.map((row) => row.querySelector('.hqw-last')?.textContent)).toEqual(['', ''])
  for (const words of [
    'Refunds are live',
    'load test',
    'Pushed the fix',
    'Which rate',
    'Show all'
  ]) {
    expect(root.textContent).not.toContain(words)
  }
})

it('a chat waiting without a person is not waiting for a reply', () => {
  chats.waitingFor = { worker: 'the load test, alarm at 19:39', lead: 'waiting' }
  const own = board()
  expect([...own.querySelectorAll('.hqw-wait')].map((line) => line.textContent)).toEqual([
    'Waiting',
    'Waiting · the load test, alarm at 19:39'
  ])
  expect(own.querySelector('details')).toBeNull()
  cleanup()

  const named = board((item) =>
    item === worker
      ? ({ who: 'Ann', title: 'the receipt' } as ReturnType<HqPlusWorkActions['waitOf']>)
      : null
  )
  expect(named.querySelector('details summary')?.textContent).toBe('Waiting for Ann')
})
