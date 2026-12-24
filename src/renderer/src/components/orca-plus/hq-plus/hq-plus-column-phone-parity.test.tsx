// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { hqPlusActivityRows, hqPlusActivityText } from '../../../../../shared/hq-plus-activity'
import { MobileBoardColumn } from '../../../../../../mobile/src/hq-plus/MobileBoardColumn'
import {
  hqpColumnRowId,
  hqpPhoneColumn
} from '../../../../../../mobile/src/hq-plus/hq-plus-phone-column'
import { macNarrow } from './HqPlusColumnPhone.fixture'
import { hqPlusColumnSample } from './hq-plus-column-sample'

const NOW = new Date(2026, 11, 22, 18, 50).getTime()
const { feed, activity } = hqPlusColumnSample(NOW)

const cardOf = (id: string, over: Partial<HqPlusCard> = {}): HqPlusCard => ({
  ...feed.cards[1].you[0].card,
  id,
  title: id,
  ...over
})

const phoneOf = (open: readonly HqPlusCard[] = [], focus: string | null = null) => (
  <MobileBoardColumn
    dark
    column={hqpPhoneColumn({ dock: feed, open, fyi: new Set(['news']) })}
    activity={hqPlusActivityRows(activity).map((row) => ({
      id: row.id,
      mark: row.mark,
      time: new Date(row.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
      text: hqPlusActivityText(row),
      go: { word: row.sessionId ? 'chat ›' : 'router ›', open: () => {} }
    }))}
    outgoing={{ count: 0, list: null, said: null }}
    focus={focus}
    t={(_key, text) => text}
    parts={{
      row: (row, { open: shown }) => (
        <p data-row={hqpColumnRowId(row)} data-shown={shown}>
          row
        </p>
      ),
      chat: (chat) => <p>{chat.title}</p>,
      person: (person) => <p>{person.name}</p>,
      project: (card) => <p>{card.slug}</p>
    }}
  />
)

const all = (root: Element, selector: string): string[] =>
  [...root.querySelectorAll(selector)].map((element) => element.outerHTML)

afterEach(cleanup)

it('the phone board column uses the same blocks as the Mac', () => {
  const mac = render(macNarrow.render()).container
  const phone = render(phoneOf()).container
  for (const [selector, count] of [
    ['.hqb-fold-h', 5],
    ['.hqb-activity-list', 1],
    ['.hqpi-tabs', 1],
    ['.hqpi-strip', 1]
  ] as const) {
    expect(all(mac, selector)).toHaveLength(count)
    expect(all(phone, selector)).toEqual(all(mac, selector))
  }
  const blocks = (root: Element): unknown[] =>
    [...root.querySelectorAll('.hqb-fold')].map((block) => ({
      ...(block as HTMLElement).dataset,
      label: block.getAttribute('aria-label'),
      body: block.querySelector('.hqb-fold-b')?.className,
      inside: [...block.querySelectorAll('.hqb-fold-b > *')].map((element) => element.className)
    }))
  expect(blocks(phone)).toEqual(blocks(mac))
  fireEvent.click([...phone.querySelectorAll('.hqpi-strip button')][2])
  expect(phone.querySelector('.hqpc-today')?.textContent).toContain('The export runs nightly now.')
})

it('every open card of the old phone Inbox stands in one block, once', () => {
  const talk = cardOf('talk', { type: 'conversation' })
  const column = hqpPhoneColumn({
    dock: {
      ...feed,
      cards: [
        {
          ...feed.cards[1],
          you: [
            {
              ...feed.cards[1].you[0],
              id: 'talk',
              card: { ...talk, conversation: { parts: [cardOf('part')] } as never }
            }
          ]
        }
      ]
    },
    open: ['part', 'approve-1', 'late-approve', 'late-note', 'news', 'late-ask'].map((id) =>
      cardOf(id, {
        type: id.endsWith('approve') ? 'approve' : id === 'late-note' ? 'wait' : 'request'
      })
    ),
    fyi: new Set(['news'])
  })
  const ids = (block: 'approve' | 'asks' | 'notes' | 'feed') =>
    column[block].map(hqpColumnRowId).toSorted()
  expect({
    approve: ids('approve'),
    asks: ids('asks'),
    notes: ids('notes'),
    feed: ids('feed')
  }).toEqual({
    approve: ['approve-1', 'late-approve'],
    asks: ['ask-1', 'late-ask', 'talk'],
    notes: ['late-note'],
    feed: ['news']
  })
})

it('a notification opens its card inside the phone board column', () => {
  const scrolled = vi.fn()
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled(this.id, !!this.closest('[hidden]'))
  }
  const { container, rerender } = render(phoneOf())
  const head = () => container.querySelector('[data-fold="asks"] .hqb-fold-h')!
  const row = (id: string) => container.querySelector<HTMLElement>(`[data-row="${id}"]`)
  fireEvent.click(head())
  expect(head().getAttribute('aria-expanded')).toBe('false')
  rerender(phoneOf([], 'reply-1'))
  expect(head().getAttribute('aria-expanded')).toBe('true')
  expect(row('reply-1')?.dataset.shown).toBe('true')
  expect(scrolled.mock.calls).toEqual([['hqp-reply-1', false]])
  // The screen forgets the card in a moment; one that arrives after that still opens.
  rerender(phoneOf([], 'news'))
  rerender(phoneOf())
  rerender(phoneOf([cardOf('news')]))
  expect(row('news')?.dataset.shown).toBe('true')
  expect(scrolled).toHaveBeenLastCalledWith('hqp-news', false)
  // The owner's own fold after it stands.
  fireEvent.click(head())
  rerender(phoneOf([cardOf('news')]))
  expect(head().getAttribute('aria-expanded')).toBe('false')
})
