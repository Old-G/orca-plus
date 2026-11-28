// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HqPlusProjectFeed as Feed } from '../../../../../shared/hq-plus-project-cards'
import type * as HqPlusLogModule from './HqPlusLog'
import type { HqPlusProjectCardContext } from './HqPlusProjectParts'

const observe = vi.hoisted(() => vi.fn((_element: HTMLElement) => () => {}))
vi.mock('./use-hq-plus-new-marks', () => ({ observeHqPlusNewRows: observe }))
// The log card under an Approve row is HqPlusLog's own business; these tests read rows and scroll.
vi.mock('./HqPlusLog', async (original) => ({
  ...(await original<typeof HqPlusLogModule>()),
  HqPlusLogCards: () => null
}))

import { HqPlusInbox } from './HqPlusInbox'
import { HqPlusProjectFeed } from './HqPlusProjectFeed'

type Card = Feed['cards'][number]
const SHOWN = { approve: true, you: true, fyi: false, wait: true, today: true, chats: true }

function card(slug: string, over: Partial<Card>): Card {
  return {
    slug,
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
  }
}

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

afterEach(() => {
  cleanup()
  observe.mockClear()
  localStorage.clear()
})

describe('HQ+ Inbox (Codex 02.11)', () => {
  // missing-project-label: rows from every project stand in one list, so each names its project.
  it('names the project on a working chat and on a person we wait for', () => {
    const working = {
      key: 'c-1',
      title: 'Fix login',
      state: 'working',
      at: 1,
      line: null,
      question: null
    }
    const feed = {
      cards: [
        card('acme-api', { chats: [working] as unknown as Card['chats'] }),
        card('acme-web', {
          persons: [{ name: 'Ann', waits: [{ id: 'w', title: 'Merge !12', at: 1 }], oldestAt: 1 }],
          waits: 1
        } as unknown as Partial<Card>)
      ],
      counts: { approve: 0, asks: 0, move: 0, wait: 1, fyi: 0 },
      fyi: []
    } as unknown as Feed
    render(<HqPlusInbox feed={feed} filter="all" emptyText="" ctx={ctx} />)

    fireEvent.click(screen.getByRole('button', { name: /Working/ }))
    expect(screen.getByText('Fix login').closest('li')?.textContent).toContain('acme-api')
    fireEvent.click(screen.getByRole('button', { name: /We wait/ }))
    expect(screen.getByText('Ann').closest('li')?.textContent).toContain('acme-web')
  })

  // unseen-rows-never-cleared: the default tab's rows lose «NEW» once seen, as the cards' rows do.
  it('watches the Inbox for rows coming into view, and the cards after a switch to Projects', () => {
    const feed = { cards: [], counts: { approve: 0, asks: 0, move: 0, wait: 0, fyi: 0 }, fyi: [] }
    const { container } = render(
      <HqPlusProjectFeed feed={feed} filter="all" onFilter={() => {}} ctx={ctx} />
    )
    expect(observe).toHaveBeenLastCalledWith(container.querySelector('.hqpi'), expect.any(Function))

    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    expect(observe).toHaveBeenLastCalledWith(
      container.querySelector('.hqpc-feed'),
      expect.any(Function)
    )
  })
  // Owner 05.11: the Inbox opens at its newest row; after that it moves only for a new Approve,
  // and any other new row leaves the scroll where he put it.
  describe('moves only for a new Approve once open', () => {
    const feedOf = (chats: number, approves: string[]) =>
      ({
        cards: [
          card('acme-api', {
            approve: approves.map((id, i) => ({ id, since: i + 1, at: i + 1 })) as Card['approve'],
            chats: Array.from({ length: chats }, (_, i) => ({
              key: `c-${i}`,
              title: `Ask ${i}`,
              state: 'asks',
              at: i + 1,
              line: null,
              question: null
            })) as unknown as Card['chats']
          })
        ],
        counts: { approve: approves.length, asks: chats, move: 0, wait: 0, fyi: 0 },
        fyi: []
      }) as unknown as Feed
    // P1b (owner 28.11): the list scrolls itself (scrollTo), never via scrollIntoView, which also lifted
    // the Board's clipped column and dropped it back after an Approve.
    const intoView = vi.fn()
    function mount() {
      const follow = vi.fn()
      HTMLElement.prototype.scrollTo = follow as never
      intoView.mockClear()
      HTMLElement.prototype.scrollIntoView = intoView
      const view = render(<HqPlusInbox feed={feedOf(1, [])} filter="all" emptyText="" ctx={ctx} />)
      return { view, follow }
    }
    const centred = { top: expect.any(Number), behavior: 'smooth' }
    afterEach(() => expect(intoView).not.toHaveBeenCalled())

    it('opens at the newest row, scrolling only its own list', () => {
      const scrollTop = vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set')
      const { view } = mount()
      expect(scrollTop).toHaveBeenCalled()
      expect(
        scrollTop.mock.contexts.every((el) => (el as HTMLElement).classList.contains('hqp-log'))
      ).toBe(true)
      expect(view.container.querySelector('.hqp-log')).not.toBeNull()
      scrollTop.mockRestore()
    })

    it('a new chat row leaves the scroll alone', () => {
      const { view, follow } = mount()
      follow.mockClear()
      view.rerender(<HqPlusInbox feed={feedOf(2, [])} filter="all" emptyText="" ctx={ctx} />)
      expect(follow).not.toHaveBeenCalled()
    })

    it('a new Approve is scrolled to the middle of the view', () => {
      const { view, follow } = mount()
      follow.mockClear()
      const feed = document.createElement('div')
      feed.className = 'hqp-log'
      const target = document.createElement('div')
      target.id = 'hqp-ap-1'
      feed.append(target)
      document.body.append(feed)
      view.rerender(<HqPlusInbox feed={feedOf(1, ['ap-1'])} filter="all" emptyText="" ctx={ctx} />)
      feed.remove()
      expect(follow).toHaveBeenCalledTimes(1)
      expect(follow).toHaveBeenCalledWith(centred)
      expect(follow.mock.contexts[0]).toBe(feed)
    })

    // Custom build (hq-approve-steady, owner 24.11): a scroll under a pointer aiming at a button
    // brought another button under it; the feed waits until the pointer leaves.
    it('a new Approve waits while the pointer is over the feed', () => {
      const { view, follow } = mount()
      follow.mockClear()
      const feed = document.createElement('div')
      feed.className = 'hqp-log'
      vi.spyOn(feed, 'matches').mockImplementation((selector) => selector === ':hover')
      const target = document.createElement('div')
      target.id = 'hqp-ap-1'
      feed.append(target)
      document.body.append(feed)
      view.rerender(<HqPlusInbox feed={feedOf(1, ['ap-1'])} filter="all" emptyText="" ctx={ctx} />)
      expect(follow).not.toHaveBeenCalled()
      feed.dispatchEvent(new Event('pointerleave'))
      expect(follow).toHaveBeenCalledWith(centred)
      feed.remove()
    })

    // Review 24.11: the effect's cleanup dropped the wait whenever the list of Approves changed.
    it('the wait outlives another Approve being decided meanwhile', () => {
      const { view, follow } = mount()
      view.rerender(<HqPlusInbox feed={feedOf(1, ['ap-0'])} filter="all" emptyText="" ctx={ctx} />)
      follow.mockClear()
      const feed = document.createElement('div')
      feed.className = 'hqp-log'
      vi.spyOn(feed, 'matches').mockImplementation((selector) => selector === ':hover')
      const target = document.createElement('div')
      target.id = 'hqp-ap-1'
      feed.append(target)
      document.body.append(feed)
      view.rerender(
        <HqPlusInbox feed={feedOf(1, ['ap-0', 'ap-1'])} filter="all" emptyText="" ctx={ctx} />
      )
      view.rerender(<HqPlusInbox feed={feedOf(1, ['ap-1'])} filter="all" emptyText="" ctx={ctx} />)
      expect(follow).not.toHaveBeenCalled()
      feed.dispatchEvent(new Event('pointerleave'))
      expect(follow).toHaveBeenCalledTimes(1)
      expect(follow).toHaveBeenCalledWith(centred)
      feed.remove()
    })

    it('a wait is dropped when the feed goes away', () => {
      const { view, follow } = mount()
      follow.mockClear()
      const feed = document.createElement('div')
      feed.className = 'hqp-log'
      vi.spyOn(feed, 'matches').mockImplementation((selector) => selector === ':hover')
      const target = document.createElement('div')
      target.id = 'hqp-ap-1'
      feed.append(target)
      document.body.append(feed)
      view.rerender(<HqPlusInbox feed={feedOf(1, ['ap-1'])} filter="all" emptyText="" ctx={ctx} />)
      view.unmount()
      feed.dispatchEvent(new Event('pointerleave'))
      expect(follow).not.toHaveBeenCalled()
      feed.remove()
    })
  })
})
