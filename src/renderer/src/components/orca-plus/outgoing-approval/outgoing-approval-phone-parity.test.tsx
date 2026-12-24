// @vitest-environment happy-dom
// The phone decides the same held message as the Mac: what it shows and what each press sends must not differ.

import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqSpace } from '../../../../../shared/hq-spaces'
import type { OutgoingApprovalOptions } from '../../../../../shared/outgoing-approval/outgoing-approval-options'
import { splitOutgoingApprovalBody } from '../../../../../shared/outgoing-approval/outgoing-approval-bell'
import { hqPlusApprovePhoneControls } from '../../../../../shared/hq-plus-views/HqPlusApprovePhone'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import type { BoardPreview } from '../../../../../shared/rpc-contract/hq-board-params'

const NOW = Date.UTC(2026, 0, 10, 12)
const side = vi.hoisted(() => ({ spaces: [] as unknown[], options: {} as unknown }))
vi.mock('../hq/use-hq-spaces', () => ({
  useHqSpaces: () => ({ spaces: side.spaces, stripeOf: () => null }),
  hqSpaceStripeStyle: () => undefined
}))
vi.mock('./use-outgoing-approval-options', () => ({
  useOutgoingApprovalOptions: () => side.options
}))

import { mobileApproveWords } from '../../../../../../mobile/src/hq-plus/mobile-approve-copy'
import {
  MobileApproveDecision,
  type HqpApproveReply
} from '../../../../../../mobile/src/hq-plus/MobileApproveDecision'
import { OutgoingApprovalCard } from './OutgoingApprovalCard'
import { outgoingApprovalControls } from './outgoing-approval-look'

const THREAD = '1700000000.000100'
const nothing: OutgoingApprovalOptions = { move: null, threads: [] }
const everything: OutgoingApprovalOptions = {
  move: { to: 'clickup', task: { id: 'TASK-1', name: 'Returns', url: 'https://acme.example/t1' } },
  threads: [
    { ts: THREAD, said: 'Which days?', at: NOW - 86_400_000 },
    { ts: '1700000000.000200', said: '', at: NOW - 2 * 86_400_000 }
  ],
  work: {
    current: 'work-one',
    suggested: true,
    choices: [
      { id: 'work-one', title: 'Returns report', why: 'The same channel' },
      { id: 'work-two', title: 'Store checkout', why: 'The same person' }
    ]
  },
  source: {
    author: 'Ann',
    where: '#acme-hub',
    at: NOW - 86_400_000,
    text: 'Can we read the orders?\nFor the report.',
    link: 'https://acme.example/p1'
  },
  always: { targetName: 'DM with Ann' }
}
const PLACED =
  '📍 Thread in #acme-hub: Ann\nSlack · send message → #acme-hub · in a thread · from «Docs»\nYes, until Friday.\n\nThe report is ready.'

const decide = vi.fn((..._args: unknown[]) => new Promise<boolean>(() => {}))
const onSend = vi.fn((_reply: HqpApproveReply) => {})
const translate = (_key: string, fallback: string, values: Record<string, unknown> = {}) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name]))

let made = 0
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { outgoingApproval: { decide } }
  })
  side.spaces = []
  side.options = everything
})
afterEach(() => {
  cleanup()
  decide.mockClear()
  onSend.mockClear()
  vi.useRealTimers()
})

/** The Mac's card and the phone's, over one held message. */
function both(
  options: OutgoingApprovalOptions = everything,
  more: { body?: string; canEdit?: boolean; readAt?: number | null; spaces?: HqSpace[] } = {}
): [Element, Element] {
  const { body = PLACED, canEdit = true, readAt = null, spaces = [] } = more
  side.options = options
  side.spaces = spaces
  made += 1
  const item: PulseInboxItem = {
    id: `inbox-${made}`,
    kind: 'decision',
    title: 'Approve an outgoing action',
    body,
    urgency: 'urgent',
    refKind: 'outgoing-approval',
    refId: 'draft-1',
    actions: canEdit ? [{ id: 'edit', label: 'Edit' }] : [],
    dedupeKey: null,
    createdAt: NOW - 3_600_000,
    readAt,
    doneAt: null,
    doneAction: null
  }
  const { place, head, text } = splitOutgoingApprovalBody(body)
  const preview: BoardPreview = {
    draftId: 'draft-1',
    room: null,
    title: head,
    body: text,
    target: '#acme-hub',
    thread: null,
    editable: canEdit,
    expires: NOW + 180_000,
    token: '1'.repeat(64),
    work: null,
    place,
    source: options.source ?? null,
    move: options.move,
    threads: options.threads,
    workOptions: options.work ?? null,
    always: options.always ?? null
  }
  const mac = render(<OutgoingApprovalCard item={item} />).container
  const phone = render(
    <MobileApproveDecision
      preview={preview}
      held={{
        place,
        title: item.title,
        head,
        text,
        unread: readAt === null,
        at: item.createdAt,
        canEdit
      }}
      hold={{ draft: () => ({}), keep: () => {} }}
      spaces={spaces}
      words={mobileApproveWords(translate, 'en')}
      dark
      box={null}
      busy={false}
      error={null}
      hint={null}
      press="one"
      onSend={onSend}
      onOpenChat={() => {}}
      onOpenLink={() => {}}
    />
  ).container
  return [mac.querySelector('.contents')!, phone.querySelector('.contents')!]
}

/** One path for a drawing, whether it came as paths and circles or already joined. */
function strokes(svg: Element): string[] {
  const drawn = [...svg.children].map((one) => {
    const of = (name: string) => Number(one.getAttribute(name))
    return one.tagName.toLowerCase() === 'circle'
      ? `M${of('cx') - of('r')} ${of('cy')}a${of('r')} ${of('r')} 0 1 0 ${2 * of('r')} 0 ${of('r')} ${of('r')} 0 1 0-${2 * of('r')} 0`
      : // A leading «m x y dx dy» is «M x y l dx dy».
        (one.getAttribute('d') ?? one.outerHTML)
          .replace(/^m(-?[\d.]+) ?(-?[\d.]+) ?(?=[-\d])/, 'M$1 $2l')
          .replace(/^m/, 'M')
  })
  return drawn.flatMap((d) => d.split(/(?=M)/).map((part) => part.trim())).sort()
}

const OWN = /^(lucide.*|peer)$/
const SAID = [
  'role',
  'title',
  'dir',
  'rows',
  'disabled',
  'data-slot',
  'data-variant',
  'data-size',
  'data-state'
]
/** What a person sees and a press reaches, less how each side builds it. */
function drawn(node: Element): unknown {
  const tag = node.tagName.toLowerCase()
  const toChat = node.textContent === 'To chat'
  const attributes = [...node.attributes]
    .filter(({ name }) => SAID.includes(name) || /^(aria-|data-approval)/.test(name))
    .filter(({ name }) => !(tag === 'span' && name === 'data-state'))
    // The Mac may start a chat about the card; the phone only opens the one there is.
    .filter(({ name }) => !(toChat && (name === 'title' || name === 'aria-busy')))
    .map(({ name, value }) => `${name}=${value}`)
    .sort()
  const look = (node.getAttribute('class') ?? '')
    .split(/\s+/)
    .filter((one) => one && !OWN.test(one))
    .sort()
  if (tag === 'svg') {
    return [tag, look, strokes(node)]
  }
  return [
    tag,
    attributes,
    look,
    tag === 'textarea' ? (node as HTMLTextAreaElement).value : null,
    [...node.childNodes].map((child) =>
      child instanceof Element ? drawn(child) : child.textContent
    )
  ]
}

const press = (cards: Element[], name: string) =>
  cards.forEach((card) => {
    const found = [...card.querySelectorAll('button')].filter(
      (one) => (one.getAttribute('aria-label') ?? one.textContent) === name
    )
    expect(found, name).toHaveLength(1)
    fireEvent.click(found[0])
  })
const type = (cards: Element[], value: string) =>
  cards.forEach((card) => fireEvent.change(card.querySelector('textarea')!, { target: { value } }))
const same = ([mac, phone]: Element[]) => expect(drawn(phone)).toEqual(drawn(mac))

const ALWAYS = 'Always for this (30 days)'
const acme: HqSpace = {
  slug: 'acme',
  name: 'Acme',
  color: '#3b82f6',
  projects: ['docs'],
  repoIds: [],
  messenger: 'telegram',
  tasks: 'clickup'
}

it.each<[string, () => [Element, Element], string]>([
  ['a plain message', () => both(nothing), 'Yes, until Friday.'],
  ['everything on offer', () => both(), 'What came in'],
  ['a card already read', () => both(everything, { readAt: NOW }), 'Which days?'],
  [
    'no place and no edit',
    () => both(nothing, { body: 'HTTP · message → acme.example\nHello Ann', canEdit: false }),
    'Hello Ann'
  ],
  ['a way back to Slack', () => both({ ...nothing, move: { to: 'slack', task: null } }), 'Slack'],
  [
    "another room's messenger",
    () =>
      both(nothing, {
        body: 'Slack · send message → #acme-hub · from docs\nHello Ann',
        spaces: [acme]
      }),
    'Acme does not use Slack'
  ]
])('the phone draws the Mac card: %s', (_what, open, said) => {
  const cards = open()
  expect(cards[1].textContent).toContain(said)
  same(cards)
})

it.each<[string, (cards: Element[]) => void]>([
  ['Approve', (cards) => press(cards, 'Approve')],
  ['Reject', (cards) => press(cards, 'Reject')],
  [
    'an edit',
    (cards) => {
      press(cards, 'Edit')
      type(cards, 'Yes, until Monday.')
      same(cards)
      press(cards, 'Send edited')
    }
  ],
  [
    'an edit taken back',
    (cards) => {
      press(cards, 'Edit')
      type(cards, 'No.')
      press(cards, 'Cancel')
      same(cards)
      press(cards, 'Approve')
    }
  ],
  [
    'a thread and a work',
    (cards) => {
      press(cards, 'Which days?')
      press(cards, 'Store checkout')
      same(cards)
      press(cards, 'Approve')
    }
  ],
  [
    '«Always»',
    (cards) => {
      press(cards, ALWAYS)
      same(cards)
      press(cards, 'Approve')
    }
  ],
  [
    '«Always» dropped by a thread',
    (cards) => {
      press(cards, ALWAYS)
      press(cards, 'Which days?')
      same(cards)
      press(cards, 'Approve')
    }
  ],
  ['the task instead', (cards) => press(cards, 'Ask in TASK-1 instead')],
  [
    'an edit sent to the task',
    (cards) => {
      press(cards, 'Edit')
      type(cards, 'Yes, until Monday.')
      press(cards, 'Ask in TASK-1 instead')
    }
  ]
])('the phone sends what the Mac sends: %s', (_what, act) => {
  act(both())
  expect(decide).toHaveBeenCalledTimes(1)
  expect(onSend).toHaveBeenCalledTimes(1)
  const [, outcome, text, choice] = decide.mock.calls[0]
  const picked = Object.keys(choice as object).length ? { choice } : {}
  expect(onSend.mock.calls[0][0]).toEqual(
    outcome === 'rejected'
      ? { action: 'reject' }
      : outcome === 'edited'
        ? { action: 'edit', text, ...picked }
        : { action: 'approve', ...picked }
  )
})

it("the phone's button, field and checkbox look like the Mac's", () => {
  const phone = hqPlusApprovePhoneControls
  const mac = outgoingApprovalControls
  const look = (view: ReactElement) => drawn(render(view).container.firstElementChild!)
  const pair = (draw: (from: typeof mac) => ReactElement) =>
    expect(look(draw(phone))).toEqual(look(draw(mac)))
  for (const disabled of [false, true]) {
    for (const variant of ['secondary', 'ghost'] as const) {
      pair(({ Button }) => (
        <Button type="button" size="xs" variant={variant} disabled={disabled} onClick={() => {}}>
          Go
        </Button>
      ))
    }
    for (const checked of [false, true]) {
      pair(({ Checkbox }) => (
        <Checkbox
          checked={checked}
          disabled={disabled}
          className="mt-0.5"
          aria-label="Always"
          onCheckedChange={() => {}}
        />
      ))
    }
  }
  pair(({ Textarea }) => (
    <Textarea
      variant="code"
      rows={6}
      value="Hello"
      autoFocus={false}
      aria-label="Text"
      onChange={() => {}}
    />
  ))
  for (const name of ['warning', 'open', 'work', 'threads', 'move'] as const) {
    pair(({ icons }) => {
      const Icon = icons[name]
      return <Icon className="size-3" aria-hidden="true" />
    })
  }
})
