// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HqPlusProjectFeed as Feed } from '../../../../../shared/hq-plus-project-cards'
import type { HqPlusProjectCardContext } from './HqPlusProjectParts'

vi.mock('./use-hq-plus-new-marks', () => ({ observeHqPlusNewRows: () => () => {} }))
vi.mock('./HqPlusLog', async (original) => ({
  ...(await original()),
  HqPlusLogCards: () => <span>approve-card</span>
}))

vi.mock('./HqPlusProjectParts', async (original) => ({
  ...(await original()),
  Line: ({ line }: { line: { what: string } }) => <li>{line.what}</li>
}))

vi.mock('./HqPlusProjectCard', () => ({
  HqPlusProjectCard: ({ card }: { card: { approve: unknown[]; you: unknown[] } }) => (
    <span>{`card-rows:${card.approve.length + card.you.length}`}</span>
  )
}))

import { HqPlusBoardColumn, hqPlusDockCount } from './HqPlusBoardDock'
import { revealBoardApproval } from './hq-plus-layout'
import { HqPlusProjectFeed } from './HqPlusProjectFeed'

type Card = Feed['cards'][number]
const SHOWN = { approve: true, you: true, fyi: false, wait: true, today: true, chats: true }
const card = (over: Partial<Card>): Card =>
  ({
    slug: 'acme-api',
    unsorted: false,
    approve: [],
    you: [],
    fyi: [],
    persons: [],
    waits: 0,
    oldestWaitAt: null,
    today: [],
    chats: [],
    lastAt: 0,
    compact: false,
    chatHits: [],
    shown: SHOWN,
    ...over
  }) as Card
const feedOf = (cards: Card[]): Feed =>
  ({
    cards,
    counts: { approve: 0, asks: 0, move: 0, wait: 0, fyi: 0 },
    fyi: []
  }) as unknown as Feed
const ctx = {
  now: 100,
  flashId: null,
  chatItem: () => null,
  closerOf: () => null,
  showChat: () => {},
  waitsOf: () => [],
  log: {
    newKeys: 'k',
    markSeen: () => {},
    projectColor: () => null,
    isOpenChat: () => false,
    selectedId: null
  }
} as unknown as HqPlusProjectCardContext
const withApprove = feedOf([
  card({
    approve: [{ id: 'a1', since: 1, at: 1, what: 'Send reply' }] as unknown as Card['approve']
  })
])

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const note = (id: string) =>
  ({ id, since: 2, at: 2, what: 'Bob owes the spec', card: { type: 'wait' } }) as unknown
const reply = (id: string) =>
  ({ id, since: 3, at: 3, what: 'Ann replied', card: { type: 'reply' } }) as unknown
const mixed = feedOf([
  card({
    approve: [{ id: 'a1', since: 1, at: 1, what: 'Send reply' }] as unknown as Card['approve'],
    you: [note('n1'), reply('r1')] as Card['you']
  })
])
const column = (feed: Feed) =>
  render(
    <HqPlusBoardColumn
      activity={<i>activity-body</i>}
      window={<i>feed-body</i>}
      dockFeed={feed}
      ctx={ctx}
    />
  )
const fold = (name: string) => screen.getByRole('region', { name })
const head = (name: string) => fold(name).querySelector('.hqb-fold-h') as HTMLButtonElement

describe('Board column of folding blocks (hq-board-fold)', () => {
  it('puts Approve on top, then Activity, Your move, Notes and the feed', () => {
    column(mixed)
    const order = Array.from(document.querySelectorAll('.hqb-fold')).map((el) =>
      el.getAttribute('data-fold')
    )
    expect(order).toEqual(['approve', 'activity', 'asks', 'notes', 'feed'])
    expect(screen.getByText('approve-card')).toBeTruthy()
    expect(hqPlusDockCount(mixed)).toBe(3)
  })

  it('approve section collapsible scroll: one block, folds by click, remembered', () => {
    column(mixed)
    expect(screen.getAllByRole('region', { name: 'Approve' })).toHaveLength(1)
    expect(head('Approve').getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(head('Approve'))
    // Why: hidden, not removed — an edit not yet sent must survive the fold.
    expect(fold('Approve').querySelector('.hqb-fold-b')?.hasAttribute('hidden')).toBe(true)
    expect(head('Approve').getAttribute('aria-expanded')).toBe('false')
    cleanup()
    column(mixed)
    expect(head('Approve').getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(head('Approve'))
    expect(fold('Approve').querySelector('.hqb-fold-b')?.hasAttribute('hidden')).toBe(false)
  })

  it('reveals Approve when requested before mounting or while folded on the Board', () => {
    localStorage.setItem('orca-plus.hq-plus-fold.approve', 'closed')
    revealBoardApproval()
    column(withApprove)
    expect(head('Approve').getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(head('Approve'))
    expect(head('Approve').getAttribute('aria-expanded')).toBe('false')
    act(() => revealBoardApproval())
    expect(head('Approve').getAttribute('aria-expanded')).toBe('true')
  })

  it('folds the feed and Notes, and remembers it', () => {
    column(mixed)
    fireEvent.click(head('Feed'))
    expect(screen.queryByText('feed-body')).toBeNull()
    fireEvent.click(head('Notes'))
    expect(fold('Notes').querySelector('.hqb-fold-b')).toBeNull()
    cleanup()
    column(mixed)
    expect(screen.queryByText('feed-body')).toBeNull()
    expect(screen.getByText('activity-body')).toBeTruthy()
    fireEvent.click(head('Feed'))
    expect(screen.getByText('feed-body')).toBeTruthy()
  })

  it('says nothing waits when there is no Approve, question or note', () => {
    column(feedOf([card({})]))
    expect(screen.getByText('Nothing waits ✓')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Approve' })).toBeTruthy()
  })

  it('keeps an Approve out of the feed window', () => {
    render(
      <HqPlusProjectFeed feed={withApprove} filter="all" onFilter={() => {}} ctx={ctx} board />
    )
    expect(screen.queryByText('approve-card')).toBeNull()
  })

  it('does not repeat the waiting rows on the Projects tab', () => {
    render(
      <HqPlusProjectFeed feed={withApprove} filter="all" onFilter={() => {}} ctx={ctx} board />
    )
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    expect(screen.getByText('card-rows:0')).toBeTruthy()
  })
})
