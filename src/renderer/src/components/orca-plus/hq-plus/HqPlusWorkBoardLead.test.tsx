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
  return render(<HqPlusWork model={model} actions={actions} board />).container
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
const STATUS_ROW =
  'Refunds are live, please try one. Checked. The staging run is green. Going · S5 the load test'

afterEach(() => {
  cleanup()
  chats.reply = {}
  chats.waitingFor = {}
  chats.summary = {}
})

it('a lead row on the board shows its summary and the newest answer under it', () => {
  chats.reply = { lead: STATUS, worker: 'Pushed the fix.' }
  const alone = board()
  expect(alone.querySelector('.hqw-summary')?.textContent).toBe(STATUS_ROW)
  expect(alone.querySelector('.hqw-newer')).toBeNull()
  expect(alone.querySelectorAll('.hqw-summary')).toHaveLength(1)
  const [leadLast, workerLast] = [...alone.querySelectorAll('button .hqw-last')]
  expect(leadLast.textContent).toBe('')
  expect(workerLast.textContent).toBe('Pushed the fix.')
  cleanup()

  const at = new Date().setHours(18, 50, 0, 0)
  chats.reply.lead = 'That is the same **load test**.'
  chats.summary.lead = {
    itemId: 'summary',
    text: STATUS,
    newer: { at, text: 'That is the same **load test**.' }
  }
  const both = board()
  expect(both.querySelector('.hqw-summary')?.textContent).toBe(STATUS_ROW)
  expect(both.querySelector('.hqw-newer')?.textContent).toBe(
    'New · 18:50 · That is the same load test.'
  )
})

it('a lead at work shows what it just said, not the whole answer read before it', () => {
  chats.reply = { lead: 'That is the same load test.' }
  lead.card = { lastAgentMessage: 'Looking at **the refund** now.' } as HqChatItem['card']
  expect(board().querySelector('.hqw-summary')?.textContent).toBe('Looking at the refund now.')
  cleanup()

  chats.reply.lead = STATUS
  lead.card = {
    lastAgentMessage: STATUS.replace(/\s+/g, ' ').slice(0, 90)
  } as HqChatItem['card']
  expect(board().querySelector('.hqw-summary')?.textContent).toBe(STATUS_ROW)
  lead.card = null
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
