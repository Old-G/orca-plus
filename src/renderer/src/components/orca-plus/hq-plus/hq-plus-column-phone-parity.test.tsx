// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { hqPlusActivityRows, hqPlusActivityText } from '../../../../../shared/hq-plus-activity'
import { hqPlusProjectFeed } from '../../../../../shared/hq-plus-project-cards'
import { HQ_INTAKE_KIND, HQ_NOTE_CARD_KEY_PREFIX } from '../../../../../shared/hq-slack-intake'
import { MobileBoardColumn } from '../../../../../../mobile/src/hq-plus/MobileBoardColumn'
import { MobileHqPlusTop } from '../../../../../../mobile/src/hq-plus/MobileHqPlusTop'
import {
  hqpColumnHeld,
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

// A background bell: it waits for nobody.
const news = cardOf('news', {
  type: 'bell',
  inbox: { id: 'bell-news', kind: 'claude-chat-limit', refId: null } as never
})

const phoneOf = (open: readonly HqPlusCard[] = [], focus: string | null = null) => (
  <MobileBoardColumn
    dark
    column={hqpPhoneColumn({ dock: feed, open })}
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

it('a card he answered by hand is one feed line on the phone, not an ask', () => {
  const answered = cardOf('answered', {
    type: 'bell',
    inbox: {
      id: 'bell-answered',
      kind: HQ_INTAKE_KIND,
      doneAt: null,
      actions: [],
      refId: JSON.stringify({
        channel: 'D1',
        ts: '1.1',
        author: 'Ann',
        venue: 'dm',
        via: 'mention',
        directRequest: true,
        text: 'the report is empty',
        at: 1,
        ownerAnswered: ['1.1']
      })
    } as never
  })
  const dock = hqPlusProjectFeed({
    items: [answered],
    waits: [],
    chats: [],
    entries: [],
    since: 0,
    filter: 'all'
  })
  const column = hqpPhoneColumn({ dock, open: [answered] })
  expect(column.feed.map(hqpColumnRowId)).toEqual(['answered'])
  expect([...column.asks, ...column.notes, ...column.approve]).toEqual([])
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
    open: [
      ...['part', 'approve-1', 'late-approve', 'late-note', 'late-ask'].map((id) =>
        cardOf(id, {
          type: id.endsWith('approve') ? 'approve' : id === 'late-note' ? 'wait' : 'reply'
        })
      ),
      news
    ]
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
  // A held message with its card in the block is that card, if the card can decide it.
  const [row] = column.approve
  if (row.type === 'ask') {
    throw new Error('an approval stands first')
  }
  const held = [{ draftId: 'draft-1' }, { draftId: 'draft-2' }]
  const beside = (over: object) => {
    const card = { ...row.line.card, inbox: null, entry: null, ...over } as HqPlusCard
    const approve = [{ ...row, line: { ...row.line, card } }]
    return hqpColumnHeld({ ...column, approve }, held, new Set(['draft-1'])).map(
      (item) => item.draftId
    )
  }
  const bell = (kind: string) => ({ inbox: { id: 'bell-1', kind, refId: 'draft-1' } })
  expect(beside(bell('outgoing-approval'))).toEqual(['draft-2'])
  expect(beside(bell('something-else'))).toEqual(['draft-1', 'draft-2'])
  // An agent's own draft has no bell: its card decides what the Mac lists for this phone.
  expect(beside({ entry: { refKind: 'draft', refId: 'draft-1' } })).toEqual(['draft-2'])
  expect(beside({ entry: { refKind: 'draft', refId: 'draft-9' } })).toEqual(['draft-1', 'draft-2'])
})

it('a card the day read knows as decided, or as another card, does not come back from the open read', () => {
  const bell = (id: string, over: object = {}) => ({ id, kind: 'hq-waiting-reply', ...over })
  const open = [
    cardOf('answered', { type: 'reply', entry: null, inbox: bell('answered') as never }),
    cardOf('skipped', { inbox: null, entry: { id: 'skipped' } as never }),
    cardOf('waits', { type: 'reply', entry: null, inbox: bell('waits') as never }),
    cardOf('note', { type: 'wait', inbox: null, entry: { id: 'note', refId: 'w1' } as never })
  ]
  const noteCard = bell('reply-1', {
    kind: HQ_INTAKE_KIND,
    dedupeKey: `${HQ_NOTE_CARD_KEY_PREFIX}w1`
  })
  const day = {
    now: 10,
    entries: [{ id: 'skipped', status: 'done' }],
    inbox: [bell('answered', { doneAt: 9 }), noteCard]
  } as never
  const left = (openAt: number, inbox?: never[]) => {
    const column = hqpPhoneColumn({
      dock: feed,
      open,
      day: { feed: inbox ? { ...(day as object), inbox } : day, openAt } as never
    })
    const ids = open.map((card) => card.id)
    return [...column.asks, ...column.notes, ...column.feed]
      .map(hqpColumnRowId)
      .filter((id) => ids.includes(id))
      .toSorted()
  }
  expect(left(5)).toEqual(['waits'])
  // An older day read decides nothing; the note's own card still stands for it.
  expect(left(20)).toEqual(['answered', 'skipped', 'waits'])
  expect(left(20, [])).toEqual(['answered', 'note', 'skipped', 'waits'])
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
  rerender(phoneOf([news]))
  expect(row('news')?.dataset.shown).toBe('true')
  expect(scrolled).toHaveBeenLastCalledWith('hqp-news', false)
  // The owner's own fold after it stands.
  fireEvent.click(head())
  rerender(phoneOf([news]))
  expect(head().getAttribute('aria-expanded')).toBe('false')
})

it('the phone HQ+ header uses the same markup as the Mac', () => {
  const onRoom = vi.fn()
  const onMode = vi.fn()
  const button = { label: 'Menu', icon: null, onPress: () => {} }
  const mac = render(macNarrow.render()).container
  const phone = render(
    <MobileHqPlusTop
      dark
      menu={button}
      waiting={2}
      rooms={[
        { slug: null, name: 'All', color: null, count: 3 },
        { slug: 'personal', name: 'Personal', color: '#22c55e', count: 0 },
        { slug: 'acme', name: 'Acme', color: '#3b82f6', count: 3 }
      ]}
      room={null}
      onRoom={onRoom}
      newRoom={{ label: 'New room', onPress: () => {} }}
      modes={[
        { id: 'headquarters', label: 'Headquarters' },
        { id: 'board', label: 'Feed' },
        { id: 'map', label: 'Map' }
      ]}
      mode="board"
      onMode={onMode}
      words={{ rooms: 'Rooms', layout: 'Layout' }}
      tools={[button]}
    />
  ).container
  // The room's name without its count is the phone's own; tips are the Mac's.
  const plain = (root: Element, selector: string): string[] =>
    all(root, selector).map((html) => html.replace(/ (aria-label|title)="[^"]*"/, ''))
  expect(all(phone, '.hqp-brand')).toEqual(all(mac, '.hqp-brand'))
  const rooms = '.hqp-room:not(.hqp-room-add)'
  expect(plain(phone, rooms)).toHaveLength(3)
  expect(plain(phone, rooms)).toEqual(plain(mac, rooms))
  const onMac = plain(mac, '.hqm-layout button')
  const modes = plain(phone, '.hqm-layout button')
  expect(modes).toHaveLength(3)
  expect(modes).toEqual(onMac)
  const parts = (root: Element): string[] =>
    [...root.querySelector('.hqp-top')!.children].map((part) => part.className)
  expect(parts(phone)).toEqual(['hqp-icon', ...parts(mac)])
  fireEvent.click(phone.querySelectorAll(rooms)[2])
  fireEvent.click(phone.querySelectorAll('.hqm-layout button')[2])
  expect([onRoom.mock.calls, onMode.mock.calls]).toEqual([[['acme']], [['map']]])
})
