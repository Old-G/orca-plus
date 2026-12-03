// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HqPlusProjectFeed as Feed } from '../../../../../shared/hq-plus-project-cards'
import type { HqPlusProjectCardContext } from './HqPlusProjectParts'

vi.mock('./use-hq-plus-new-marks', () => ({ observeHqPlusNewRows: () => () => {} }))
vi.mock('./HqPlusLog', async (original) => ({
  ...(await original()),
  HqPlusLogCards: () => <span>approve-card</span>
}))

import { HqPlusBoardColumn } from './HqPlusBoardDock'

const feed = (approve: unknown[]): Feed =>
  ({
    cards: [
      {
        slug: 'acme-api',
        unsorted: false,
        approve,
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
        shown: { approve: true, you: true, fyi: false, wait: true, today: true, chats: true }
      }
    ],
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
const column = (f: Feed) =>
  render(<HqPlusBoardColumn activity={<i>a</i>} window={<i>f</i>} dockFeed={f} ctx={ctx} />)

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Approve is visible at once (T5, owner 03.12)', () => {
  it('is the first block, open, with no cards waiting', () => {
    column(feed([]))
    const first = document.querySelector('.hqb-fold')
    expect(first?.getAttribute('data-fold')).toBe('approve')
    expect(first?.getAttribute('data-open')).toBe('true')
    expect(screen.getByText('Nothing to approve')).toBeTruthy()
  })

  it('is first and open with a card, and the empty text is gone', () => {
    column(feed([{ id: 'a1', since: 1, at: 1, what: 'Send reply' }]))
    const first = document.querySelector('.hqb-fold')
    expect(first?.getAttribute('data-fold')).toBe('approve')
    expect(first?.getAttribute('data-open')).toBe('true')
    expect(screen.getByText('approve-card')).toBeTruthy()
    expect(screen.queryByText('Nothing to approve')).toBeNull()
  })
})
