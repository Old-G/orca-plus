// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqBoardProject, HqBoardRoom, HqBoardRow } from '../../../../../shared/hq-board-wire'
import { hqBoardSearch, HqBoardWireSchema } from '../../../../../shared/hq-board-wire'
import { hqPlusShortAge } from '../../../../../shared/hq-plus-short-age'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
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
import { MobileBoardRows } from '../../../../../../mobile/src/hq-plus/MobileBoardRows'

const NOW = new Date(2026, 11, 22, 18, 50).getTime()
const text = (root: Element, selector: string): string =>
  root.querySelector(selector)?.textContent ?? ''

const macRow = (row: Element) => ({
  name: text(row, '.hqw-tt'),
  project: text(row, '.hqw-proj'),
  letters: text(row, '.hqw-tile'),
  status: text(row, '.hqp-badge') || 'Idle',
  tone: row.querySelector('.hqp-badge')?.getAttribute('data-tone') ?? null,
  mr: text(row, '.hqw-mr'),
  age: text(row, '.hqw-tr > .hqw-age'),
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
  mr: row.mr ?? '',
  age: hqPlusShortAge(row.at, NOW),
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

beforeEach(() => localStorage.clear())
afterEach(cleanup)

const translate = (_key: string, text: string, values?: Record<string, unknown>): string =>
  text.replace(/\{\{(\w+)\}\}/g, (_all, name: string) => String(values?.[name]))

/** The sample with every state a row can wear, on the Mac and as the phone gets it. */
function bothBoards(
  change: (items: HqChatItem[]) => HqChatItem[] = (items) => items,
  said: Record<string, string> = {},
  statusLines: Record<string, HqLiveSession['statusLine']> = {}
) {
  const { facts, summaries, ...sample } = hqPlusBoardSample(NOW)
  const replies = new Map([
    ...sample.replies,
    ['support-lead', 'BLOCKED: the staging key is gone'],
    ...Object.entries(said)
  ])
  replies.forEach((reply, id) => reads.replies.set(id, reply))
  summaries.forEach((summary, id) => reads.summaries.set(id, summary))
  const items = facts.items.map((item) =>
    item.key === 'support-lead' ? ({ ...item, group: 'done' } as HqChatItem) : item
  )
  const { model, projects, readers } = hqPlusBoardOf({
    ...facts,
    items: change(items),
    sessions: facts.sessions.map((session) =>
      session.sessionId in statusLines
        ? { ...session, statusLine: statusLines[session.sessionId] }
        : session
    )
  })
  const wire = HqBoardWireSchema.parse({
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
  })
  const actions = actionsOf(readers)
  return {
    room: wire.rooms[0],
    actions,
    mac: <HqPlusWork model={model} projects={projects} actions={actions} />
  }
}

const phoneOf = (board: HqBoardRoom, onOpen = vi.fn(), searched = false) => (
  <MobileBoardRows
    board={board}
    dark
    searched={searched}
    now={NOW}
    computedAt={NOW}
    t={translate}
    onOpen={onOpen}
  />
)

const markup = (block: Element | null): string => {
  const copy = block!.cloneNode(true) as Element
  // The Mac's + and × buttons; the phone's are still to come.
  copy.querySelectorAll('.hqw-acts').forEach((buttons) => buttons.remove())
  // A draft's tooltip quotes the draft: it stays on the Mac.
  copy.querySelectorAll('.hqp-badge').forEach((badge) => badge.removeAttribute('title'))
  // The Mac's field carries its Tailwind classes, which the phone page does not have.
  copy.querySelectorAll('input').forEach((field) => field.replaceWith(field.placeholder))
  return copy.innerHTML
}

const names = (root: Element, selector: string): (string | null)[] =>
  [...root.querySelectorAll(selector)].map((element) => element.textContent)

it('the phone board shows the same projects, leads and rows as the Mac board', () => {
  const { facts, replies, summaries } = hqPlusBoardSample(NOW)
  replies.forEach((reply, id) => reads.replies.set(id, reply))
  summaries.forEach((summary, id) => reads.summaries.set(id, summary))
  const { model, projects, readers } = hqPlusBoardOf(facts)
  const { container } = render(
    <HqPlusWork model={model} projects={projects} actions={actionsOf(readers)} />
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

it('the phone board row uses the same markup as the Mac', () => {
  const { room, mac } = bothBoards()
  const phone = render(phoneOf(room)).container
  const rowsOf = (root: Element) => [...root.querySelectorAll('.hqw-table')].map(markup)
  expect(rowsOf(phone)).toEqual(rowsOf(render(mac).container))
  // The states a row can wear are all in what was compared.
  for (const mark of ['data-lead', 'data-you', 'data-live', 'data-urgent', 'hqp-pc-kids']) {
    expect(phone.innerHTML).toContain(mark)
  }
  expect(phone.querySelector('details.hqw-wait')).not.toBeNull()
})

it('the phone project card uses the same markup as the Mac', () => {
  const { room, mac, actions } = bothBoards()
  const onOpen = vi.fn()
  const phone = render(phoneOf(room, onOpen)).container
  const desk = render(mac).container
  for (const root of [phone, desk]) {
    fireEvent.click(root.querySelector('.hqw-closed-h')!)
  }
  // The whole Board, not only the cards: the search, the chats without a lead, Other projects.
  expect(markup(phone.querySelector('.hqw'))).toBe(markup(desk.querySelector('.hqw')))
  expect(names(phone, '.hqw-project strong')).toEqual([
    'Acme Store',
    'Billing',
    'Help desk',
    'Notes',
    'Lab'
  ])
  // The card's name and the lead's title both open the lead, as on the Mac.
  for (const [root, open] of [
    [phone, onOpen],
    [desk, actions.onOpen]
  ] as const) {
    fireEvent.click(root.querySelector('button.hqw-identity')!)
    fireEvent.click(root.querySelector('.hqw-run-open')!)
    expect(open).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenNthCalledWith(1, expect.objectContaining({ key: 'store-lead' }))
    expect(open).toHaveBeenNthCalledWith(2, expect.objectContaining({ key: 'store-lead' }))
  }

  // A Mac from before sends none of the new fields: its board is still drawn, and nothing folds.
  const oldRow = ({
    children: _children,
    you: _you,
    live: _live,
    urgent: _urgent,
    foldable: _foldable,
    placedAt: _placedAt,
    ...row
  }: HqBoardRow) => row
  const oldProject = ({ runs, ...project }: HqBoardProject) => ({
    ...project,
    runs: runs.map(({ names: _names, ...run }) => ({ ...run, rows: run.rows.map(oldRow) }))
  })
  const { looseCount: _looseCount, ...rest } = room
  const old = HqBoardWireSchema.parse({
    computedAt: NOW,
    rooms: [
      {
        ...rest,
        active: room.active.map(oldProject),
        other: room.other.map(oldProject),
        loose: room.loose.map(oldRow)
      }
    ]
  }).rooms[0]
  const older = render(phoneOf(old)).container
  expect(older.querySelectorAll('.hqw-row')).toHaveLength(phone.querySelectorAll('.hqw-row').length)
  expect(older.querySelector('button.hqw-rs')).toBeNull()
})

it('the phone lead header folds its chats like the Mac', () => {
  const before = bothBoards((items) => items.filter(({ key }) => key !== 'store-w1'))
  const phone = render(phoneOf(before.room))
  const desk = render(before.mac)
  const roots = [phone.container, desk.container]
  const team = (root: Element) => root.querySelector('.hqw-team')!
  const toggle = () =>
    roots.forEach((root) => fireEvent.click(team(root).querySelector('button.hqw-rs')!))
  const same = () => expect(markup(team(phone.container))).toBe(markup(team(desk.container)))
  const shown = () => names(team(phone.container), '.hqw-tt')
  const [lead, receipt, load] = ['Checkout without extra steps', 'Receipt wording', 'Load test']
  expect(shown().toSorted()).toEqual([lead, load, receipt])

  toggle()
  same()
  expect(team(phone.container).querySelector('.hqw-rs')?.getAttribute('aria-expanded')).toBe(
    'false'
  )
  // The lead and the chat that waits for Ann never hide.
  expect(shown()).toEqual([lead, receipt])

  // A worker opened after the fold is counted, not hidden unseen.
  const after = bothBoards((items) =>
    items.map((item) =>
      item.key === 'store-w1' ? { ...item, placedAt: Date.now() + 60_000 } : item
    )
  )
  phone.rerender(phoneOf(after.room))
  desk.rerender(after.mac)
  same()
  expect(team(phone.container).querySelector('.hqw-fresh')?.textContent).toBe('+1 new')
  expect(shown()).toEqual([lead, receipt])

  toggle()
  same()
  expect(shown()).toHaveLength(4)
})

it('a fold on the phone never hides a chat its own answer calls blocked or waiting', () => {
  const said = { 'store-w1': 'BLOCKED: no key.', 'store-w3': "Don't close: the receipt from Ann." }
  const { room } = bothBoards(
    (items) =>
      items.map((item) =>
        item.key in said ? ({ ...item, group: 'quiet', card: null } as HqChatItem) : item
      ),
    said
  )
  const rows = room.active.flatMap(({ runs }) => runs.flatMap((run) => run.rows))
  for (const key of Object.keys(said)) {
    expect(rows.find((row) => row.key === key)?.foldable, key).toBe(false)
  }
})

it('the phone counts new chats by the clock of the Mac', () => {
  const run = 'clock'
  const boardWith = (keys: string[]) => {
    const { room } = bothBoards()
    const [store] = room.active
    const rows = store.runs[0].rows
      .filter(({ key }) => keys.includes(key))
      .map((row) => (row.key === 'store-w1' ? { ...row, placedAt: NOW + 60_000 } : row))
    return { ...room, active: [{ ...store, runs: [{ ...store.runs[0], key: run, rows }] }] }
  }
  // The phone's clock runs an hour ahead of the board.
  vi.useFakeTimers({ now: NOW + 3_600_000, toFake: ['Date'] })
  try {
    const phone = render(phoneOf(boardWith(['store-lead', 'store-w3'])))
    fireEvent.click(phone.container.querySelector('button.hqw-rs')!)
    phone.rerender(phoneOf(boardWith(['store-lead', 'store-w3', 'store-w1'])))
    expect(phone.container.querySelector('.hqw-fresh')?.textContent).toBe('+1 new')
  } finally {
    vi.useRealTimers()
  }
})

it('the phone board search finds a project or a lead', () => {
  const { room, mac } = bothBoards()
  const phone = render(phoneOf(room)).container
  const desk = render(mac).container
  const search = (words: string): string[] => {
    const found = [phone, desk].map((root) => {
      fireEvent.change(root.querySelector('.hqw-search')!, { target: { value: words } })
      return markup(root.querySelector('.hqw'))
    })
    expect(found[0], words).toBe(found[1])
    return names(phone, '.hqw-project strong').map(String)
  }
  expect(search('LAB')).toEqual(['Lab'])
  const lead = room.active[1].runs[0].names!.find((name) => name !== room.active[1].name)!
  expect(search(lead.toUpperCase())).toEqual(['Billing'])
  expect(phone.querySelector('.hqw-closed-h')).toBeNull()
  expect(search('nowhere')).toEqual([])
  expect(phone.textContent).toContain('no such project')
  expect(search('')).toEqual(['Acme Store', 'Billing', 'Help desk'])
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

it('the Mac and the phone name a chat that can close and one without a verdict', () => {
  const { room, mac } = bothBoards(
    (items) => items.map((item) => (item.key === 'store-w3' ? { ...item, group: 'quiet' } : item)),
    { 'store-w3': 'The load test held.\nЧат можно закрывать' }
  )
  const roots = [render(phoneOf(room)).container, render(mac).container]
  for (const root of roots) {
    fireEvent.click(root.querySelector('.hqw-closed-h')!)
    const statusOf = (name: string) =>
      [...root.querySelectorAll('.hqw-row')].map(macRow).find((row) => row.name === name)?.status
    expect(statusOf('Load test')).toBe('can close')
    expect(statusOf('Try the new font')).toBe('no verdict')
  }
})

it('the Mac and the phone show the status line of an unread chat, and no fold hides it', () => {
  const { room, mac } = bothBoards(undefined, undefined, {
    'store-w3': { kind: 'overdue', text: `at 18:40 I will check ${'x'.repeat(500)}` },
    'notes-chat': { kind: 'quiet', text: 'the word of Ann' },
    // At work again: its old words say nothing.
    'store-w1': { kind: 'overdue', text: 'at 18:00' }
  })
  for (const root of [render(phoneOf(room)).container, render(mac).container]) {
    root.querySelectorAll('.hqw-closed-h').forEach((fold) => fireEvent.click(fold))
    const rowOf = (name: string) =>
      [...root.querySelectorAll('.hqw-row')].map(macRow).find((row) => row.name === name)
    expect(rowOf('Load test')?.status).toBe('done')
    expect(rowOf('Load test')?.wait).toContain('overdue check · at 18:40 I will check')
    expect(rowOf('Release notes for December')?.wait).toBe('Waiting · the word of Ann')
    expect(rowOf('Refund button on the order page')?.wait).toBe('')
  }
  const rows = room.active.flatMap(({ runs }) => runs.flatMap((run) => run.rows))
  expect(rows.find(({ key }) => key === 'store-w3')).toMatchObject({ foldable: false })
  expect(rows.find(({ key }) => key === 'store-w3')?.wait?.text).toHaveLength(400)
})
