// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HqChatItem } from '../hq/hq-chat-list'

vi.mock('../hq/HqChatAvatar', () => ({
  useHqChatTitle: (item: HqChatItem) => item.key
}))
vi.mock('./use-hq-plus-chat-chip', () => ({
  useHqPlusChatChip: (item: HqChatItem) => ({
    chip: null,
    waitingFor: null,
    live: false,
    reply: `reply of ${item.key}`
  })
}))
vi.mock('./HqPlusNewChatMenu', () => ({
  HqPlusNewChatMenu: ({
    worktreeId,
    children
  }: {
    worktreeId: string
    children: React.ReactElement
  }) => <span data-worktree={worktreeId}>{children}</span>
}))

const hqPlusCall = vi.fn()
vi.mock('./use-hq-plus-data', () => ({
  hqPlusCall: (...args: unknown[]) => hqPlusCall(...args)
}))

import { HqPlusWork, type HqPlusWorkActions } from './HqPlusWork'
import type { HqPlusWorkModel } from './hq-plus-work-view'
import { hqPlusBoardProjects } from './hq-plus-board-projects'

const chat = (key: string, repoId = 'r1'): HqChatItem =>
  ({
    key,
    kind: 'chat',
    tab: { contentType: 'terminal' },
    group: 'quiet',
    projectName: 'acme',
    repoId,
    sortAt: 0,
    placedAt: 0,
    card: null
  }) as unknown as HqChatItem

const lead = chat('lead')
const model = {
  needsYou: [],
  closedActiveToday: [],
  runs: [
    {
      key: 'run',
      lead,
      leadSession: 'lead',
      hub: lead,
      rows: [lead, chat('a'), chat('b', 'r2')].map((item) => ({
        item,
        depth: 0,
        children: 0
      })),
      counts: { chats: 3, projects: 2, working: 0, needsYou: 0 }
    }
  ]
} as unknown as HqPlusWorkModel

afterEach(cleanup)

function actions(close = vi.fn()): HqPlusWorkActions {
  return {
    now: 0,
    picked: null,
    onOpen: vi.fn(),
    onOpenClosed: vi.fn(),
    slugOf: (item) => `proj-${item.repoId}`,
    colorOf: () => null,
    tileOf: () => ({ letters: 'AC', color: null }),
    colorOfProject: () => null,
    nameOf: () => null,
    waitOf: () => null,
    closerOf: () => ({ working: false, close }),
    newChatWorktreeOf: (item) => `wt-${item.repoId}`
  }
}

describe('board row actions (T5e)', () => {
  it('× on a row closes that chat only', () => {
    const close = vi.fn()
    render(<HqPlusWork model={model} actions={actions(close)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Close chat a' }))
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('«+» of a row starts a chat in that row’s project; the lead’s group has «+ chat» too', () => {
    const { container } = render(<HqPlusWork model={model} actions={actions()} />)
    const plus = screen.getByRole('button', { name: 'New chat in proj-r2' })
    expect(plus.closest('[data-worktree]')?.getAttribute('data-worktree')).toBe('wt-r2')
    const runNew = container.querySelector('.hqw-run-new')
    expect(runNew?.closest('[data-worktree]')?.getAttribute('data-worktree')).toBe('wt-r1')
  })

  it('a board row’s tooltip names the project, not what the chat said', () => {
    const { container } = render(<HqPlusWork model={model} actions={actions()} />)
    const rows = [...container.querySelectorAll('button.hqw-tr')]
    expect(rows.map((row) => row.getAttribute('title'))).toEqual(['proj-r1', 'proj-r1', 'proj-r2'])
  })
})

describe('one lead per project', () => {
  const hqLead = {
    ...chat('hq-lead', 'hq'),
    tab: { contentType: 'agent-session', entityId: 'hq-lead', label: 'LEAD · Store' }
  } as unknown as HqChatItem
  const run = { ...model.runs[0], lead: hqLead, hub: hqLead, rows: [{ item: hqLead, depth: 0 }] }
  const buttons = (plan: { title: string; project?: string; displayOnly?: true } | null) => {
    const projects = hqPlusBoardProjects({
      hqRepoId: 'hq',
      repos: [
        { id: 'hq', displayName: 'HQ' },
        { id: 'store', displayName: 'Store' }
      ],
      slugs: new Map([['store', 'store']]),
      plans: new Map(plan ? [['hq-lead', plan]] : []),
      sessions: new Map([['hq-lead', { project: 'HQ' }]]),
      runs: [run as never],
      room: null,
      roomOfRepo: new Map()
    }).filter(({ runs }) => runs.length > 0)
    expect(projects.map(({ slug }) => slug)).toEqual(['store'])
    const launch = (repoId: string, parent?: HqChatItem) => (
      <button type="button">
        {parent ? `+ chat under ${parent.key}` : `Start lead ${repoId}`}
      </button>
    )
    render(
      <HqPlusWork
        model={model}
        projects={projects}
        actions={{ ...actions(), nameOf: () => null, launch }}
      />
    )
    const found = screen
      .getAllByRole('button')
      .map((button) => button.textContent ?? '')
      .filter((text) => /^(\+ chat|Start lead)/.test(text))
    cleanup()
    return found
  }

  it("Start lead becomes + chat when the project's lead lives in HQ", () => {
    expect(buttons({ title: 'Refunds', project: 'store' })).toEqual(['+ chat under hq-lead'])
    // A finished plan, or only a title that sounds like the project, leaves the project without a lead.
    const without = ['Start lead store', '+ chat under hq-lead']
    expect(buttons({ title: 'Refunds', project: 'store', displayOnly: true })).toEqual(without)
    expect(buttons({ title: 'Store refunds' })).toEqual(without)
  })
})

describe('closed chats of the day', () => {
  const closed = (ids: readonly string[], lastActivityAt = 1) =>
    ({
      ...model,
      closedActiveToday: ids.map((id) => ({
        sessionId: id,
        name: `closed ${id}`,
        project: null,
        lastActivityAt
      }))
    }) as unknown as HqPlusWorkModel
  const unfold = () => fireEvent.click(screen.getByRole('button', { name: /active today/ }))
  const lines = (root: HTMLElement) =>
    [...root.querySelectorAll('.hqw-closed-row')].map(
      (row) => row.querySelector('.hqw-did')?.textContent ?? null
    )

  it('a closed chat says what it did', async () => {
    hqPlusCall
      .mockReset()
      .mockResolvedValue({ ok: true, result: { did: { a: 'Merged the fix.' } } })
    const before = render(<HqPlusWork model={model} actions={actions()} />)
    const open = before.container.querySelector('.hqw-run')?.outerHTML
    before.unmount()

    const { container } = render(<HqPlusWork model={closed(['a', 'b'])} actions={actions()} />)
    expect(hqPlusCall).not.toHaveBeenCalled()
    unfold()
    await screen.findByText('Merged the fix.')
    expect(lines(container)).toEqual(['Merged the fix.', null])
    expect(hqPlusCall.mock.calls).toEqual([['hq.closedDid', { sessionIds: ['a', 'b'] }]])
    // The open chats look as they did.
    expect(open).toBeTruthy()
    expect(container.querySelector('.hqw-run')?.outerHTML).toBe(open)
  })

  it('asks again after a failed read and for a chat that spoke since, and only for those on view', async () => {
    hqPlusCall.mockReset().mockResolvedValue({ ok: false, message: 'busy' })
    const many = Array.from({ length: 25 }, (_, index) => `c${index}`)
    const view = render(<HqPlusWork model={closed(many)} actions={actions()} />)
    unfold()
    await vi.waitFor(() => expect(hqPlusCall).toHaveBeenCalledTimes(1))
    expect(hqPlusCall.mock.calls[0]?.[1]).toEqual({ sessionIds: many.slice(0, 20) })
    expect(lines(view.container)).toEqual(Array(20).fill(null))

    hqPlusCall.mockResolvedValue({ ok: true, result: { did: { c0: 'First.' } } })
    view.rerender(<HqPlusWork model={closed(many)} actions={{ ...actions(), now: 60_000 }} />)
    await screen.findByText('First.')

    hqPlusCall.mockResolvedValue({ ok: true, result: { did: { c0: 'Second.' } } })
    view.rerender(<HqPlusWork model={closed(['c0'], 2)} actions={actions()} />)
    await screen.findByText('Second.')
    expect(hqPlusCall).toHaveBeenCalledTimes(3)
  })
})
