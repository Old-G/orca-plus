// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { HqBoardProject, HqBoardRow } from '../../../../../shared/hq-board-wire'
import { hqBoardSearch, HqBoardWireSchema } from '../../../../../shared/hq-board-wire'
import { hqPlusShortAge } from '../../../../../shared/hq-plus-short-age'
import type { HqChatItem } from '../hq/hq-chat-list'

const reads = vi.hoisted(() => ({
  replies: new Map<string, string>(),
  summaries: new Map<string, unknown>()
}))
vi.mock('../hq/HqChatAvatar', () => ({
  useHqChatTitle: (item: HqChatItem) => (item.kind === 'chat' ? item.tab.label : '')
}))
vi.mock('./use-hq-plus-last-reply', () => ({
  useHqPlusLastReply: (sessionId: string) => reads.replies.get(sessionId) ?? null,
  useHqPlusLeadSummary: (sessionId: string | null) =>
    sessionId ? reads.summaries.get(sessionId) : undefined
}))

import { HqPlusWork, type HqPlusWorkActions } from './HqPlusWork'
import { hqPlusBoardOf, type HqPlusBoardReaders } from './hq-plus-board-model'
import { boardSections } from './hq-plus-board-projects'
import { hqPlusBoardSample } from './hq-plus-board-sample'
import { hqPlusBoardWireRoom } from './hq-plus-board-wire-build'

const NOW = new Date(2026, 11, 22, 18, 50).getTime()
const text = (root: Element, selector: string): string =>
  root.querySelector(selector)?.textContent ?? ''

const macRow = (row: Element) => ({
  name: text(row, '.hqw-tt'),
  project: text(row, '.hqw-proj'),
  letters: text(row, '.hqw-tile'),
  status: text(row, '.hqp-badge') || 'Idle',
  tone: row.querySelector('.hqp-badge')?.getAttribute('data-tone') ?? null,
  last: text(row, '.hqw-last'),
  mr: text(row, '.hqw-mr'),
  age: text(row, '.hqw-tr > .hqw-age'),
  summary: text(row, '.hqw-summary'),
  newer: text(row, '.hqw-newer'),
  ask: text(row, '.hqw-ask').replace(/^Your move · /, ''),
  wait: row.nextElementSibling?.classList.contains('hqw-wait')
    ? (row.nextElementSibling.textContent ?? '')
    : ''
})

const phoneRow = (row: HqBoardRow) => ({
  name: row.name,
  project: row.project,
  letters: row.letters,
  status: row.status?.label ?? 'Idle',
  tone: row.status?.tone ?? null,
  last: row.last,
  mr: row.mr ?? '',
  age: hqPlusShortAge(row.at, NOW),
  summary: row.summary ?? '',
  newer: row.newer?.text ?? '',
  ask: row.ask ?? '',
  wait: row.wait ? `Waiting for ${row.wait.who}${row.wait.text}` : ''
})

const actionsOf = (readers: HqPlusBoardReaders): HqPlusWorkActions => ({
  ...readers,
  now: NOW,
  picked: null,
  onOpen: vi.fn(),
  onOpenClosed: vi.fn(),
  colorOfProject: () => null,
  launch: () => null
})

afterEach(cleanup)

it('the phone board shows the same projects, leads and rows as the Mac board', () => {
  const { facts, replies, summaries } = hqPlusBoardSample(NOW)
  replies.forEach((reply, id) => reads.replies.set(id, reply))
  summaries.forEach((summary, id) => reads.summaries.set(id, summary))
  const { model, projects, readers } = hqPlusBoardOf(facts)
  const { container } = render(
    <HqPlusWork board model={model} projects={projects} actions={actionsOf(readers)} />
  )
  fireEvent.click(container.querySelector('.hqw-closed-h')!)
  const mac = (active: boolean) =>
    [...container.querySelectorAll(`.hqw-project[data-active="${active}"]`)].map((project) => ({
      name: text(project, '.hqw-identity strong'),
      runs: [...project.querySelectorAll('.hqw-team')].map((run) => ({
        title: text(run, '.hqw-rt'),
        count: text(run, '.hqw-rs').replace('▸', ''),
        rows: [...run.querySelectorAll('.hqw-row')].map(macRow)
      }))
    }))

  const room = HqBoardWireSchema.parse({
    computedAt: NOW,
    rooms: [
      hqPlusBoardWireRoom({
        room: 'acme',
        model,
        projects,
        readers,
        reads: {
          titleOf: (item) => (item.kind === 'chat' ? item.tab.label : ''),
          replyOf: (item) => replies.get(item.key) ?? null,
          summaryOf: (item) => summaries.get(item.key)
        },
        now: NOW
      })
    ]
  }).rooms[0]
  const phone = (list: HqBoardProject[]) =>
    list.map(({ name, runs }) => ({
      name,
      runs: runs.map(({ title, count, rows }) => ({ title, count, rows: rows.map(phoneRow) }))
    }))

  expect(phone(room.active)).toEqual(mac(true))
  expect(phone(room.other)).toEqual(mac(false))
  expect(room.loose.map(phoneRow)).toEqual(
    [...container.querySelectorAll('.hqw-loose .hqw-row')].map(macRow)
  )
  // The sample itself: two live leads with their workers in the Mac's order, then the quiet lead.
  expect(room.active.map(({ name }) => name)).toEqual(['Acme Store', 'Billing', 'Help desk'])
  expect(room.other.map(({ name }) => name)).toEqual(['Notes', 'Lab'])
  const store = room.active[0].runs[0].rows
  expect(store.filter(({ lead }) => lead).map(({ key }) => key)).toEqual(['store-lead'])
  expect(store.map(({ key }) => key).sort()).toEqual([
    'store-lead',
    'store-w1',
    'store-w2',
    'store-w3'
  ])
  expect(store.find(({ key }) => key === 'store-w2')?.wait?.who).toBe('Ann')
  expect(room.active[1].runs[0].rows[0].ask).toBe(
    'Which rate goes on the invoice: the order day or the payment day?'
  )
})

it('a project with any open chat is never under other projects', () => {
  const { facts } = hqPlusBoardSample(NOW)
  // An idle, a done and a waiting chat, the waiting one's project last; Notes and Lab have no block.
  const states = { 'support-lead': 'quiet', 'billing-lead': 'done', 'store-w2': 'quiet' } as const
  const items = facts.items.flatMap((item) => {
    const group = Object.entries(states).find(([key]) => key === item.key)?.[1]
    return group ? [{ ...item, group }] : []
  })
  const { model, projects, readers } = hqPlusBoardOf({
    ...facts,
    items,
    repos: facts.repos.toReversed()
  })
  const names = (list: readonly { name: string }[]) => list.map(({ name }) => name)
  // Picking a quiet chat must not move its project.
  for (const picked of [null, 'billing-lead']) {
    const mac = boardSections(projects, '', { ...actionsOf(readers), picked }, () => false)
    expect(names(mac.active)).toEqual(['Acme Store', 'Help desk', 'Billing'])
    expect(names(mac.other)).toEqual(['Lab', 'Notes'])
  }
  const phone = hqPlusBoardWireRoom({
    room: 'acme',
    model,
    projects,
    readers,
    reads: { titleOf: () => '', replyOf: () => null, summaryOf: () => undefined },
    now: NOW
  })
  expect(names(phone.active)).toEqual(['Acme Store', 'Help desk', 'Billing'])
  expect(names(phone.other)).toEqual(['Lab', 'Notes'])
})

it('the phone board finds a folded project by its own name', () => {
  const { facts } = hqPlusBoardSample(NOW)
  const { model, projects, readers } = hqPlusBoardOf({
    ...facts,
    links: { links: [], continues: [], ...facts.links, projectParts: { lab: 'store' } },
    slugOfRepo: new Map([...facts.slugOfRepo, ['lab', 'lab']]),
    repos: facts.repos.map((repo) =>
      repo.id === 'lab' ? { ...repo, displayName: 'Test bench' } : repo
    )
  })
  const room = HqBoardWireSchema.parse({
    computedAt: NOW,
    rooms: [
      hqPlusBoardWireRoom({
        room: 'acme',
        model,
        projects,
        readers,
        reads: { titleOf: () => '', replyOf: () => null, summaryOf: () => undefined },
        now: NOW
      })
    ]
  }).rooms[0]
  const found = (search: string) => hqBoardSearch(room, search).active.map(({ name }) => name)
  expect(found('test BENCH')).toEqual(['Acme Store'])
  expect(found('lab')).toEqual(['Acme Store'])
  expect(found('nowhere')).toEqual([])
  // An older Mac sends no such names: its board still reads and searches.
  const old = room.active.map(({ folded: _names, ...project }) => project)
  const older = HqBoardWireSchema.parse({ computedAt: NOW, rooms: [{ ...room, active: old }] })
  expect(hqBoardSearch(older.rooms[0], 'acme').active.map(({ name }) => name)).toEqual([
    'Acme Store'
  ])
})
