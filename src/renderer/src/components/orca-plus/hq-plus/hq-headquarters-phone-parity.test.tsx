// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { HqChatWireListSchema } from '../../../../../shared/hq-chat-wire'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import { Button } from '@/components/ui/button'
import { HeadquartersCheckpoint } from '../../../../../shared/hq-plus-views/HeadquartersCheckpoint'
import {
  HeadquartersPhone,
  HeadquartersPhoneButton
} from '../../../../../shared/hq-plus-views/HeadquartersPhone'

const NOW = Date.UTC(2026, 0, 10, 12)
vi.mock('@/lib/window-activity/use-now', () => ({ useNow: () => Date.UTC(2026, 0, 10, 12) }))

import {
  headquartersWords as phoneWords,
  headquartersWorkWords as phoneWorkWords
} from '../../../../../../mobile/src/hq-plus/mobile-headquarters-copy'
import { WorkCheckpoint } from './HeadquartersCheckpoint'
import { HeadquartersFeed, headquartersIcons } from './HeadquartersFeed'

afterEach(cleanup)

const mobileTranslate = (_key: string, fallback: string, values: Record<string, unknown> = {}) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name]))

const work = (workId: string, more: Partial<HeadquartersCard> = {}): HeadquartersCard => ({
  workId,
  plan: workId,
  title: `Title of ${workId}`,
  room: 'work',
  project: 'Store',
  revision: 1,
  lead: workId,
  worktreeId: null,
  address: `store/${workId}`,
  members: [workId],
  state: 'going',
  closed: false,
  review: false,
  goal: '',
  origin: 'lead',
  at: NOW - 5 * 60_000,
  next: `Next of ${workId}`,
  decision: '',
  total: 0,
  finished: 0,
  decisions: [],
  questions: [],
  ...more
})
const decision = (id: string) => ({
  decisions: [{ id, source: 'Plan', title: `Keep ${id}?`, live: true }]
})
const cards = [
  work('picked', { chatOpen: true, total: 4, finished: 1, ...decision('one') }),
  work('second', decision('two')),
  work('third', { project: 'Site', ...decision('three') }),
  work('fourth', { project: 'Site', ...decision('four') }),
  work('waits', { project: 'Site', state: 'waiting', goal: 'Ship the site' }),
  work('reported', { result: { phase: 'reported' } as HeadquartersCard['result'] })
]

function Phone({ drafts }: { drafts: readonly string[] | undefined }) {
  const [query, setQuery] = useState('')
  return (
    <HeadquartersPhone
      cards={cards}
      query={query}
      onQuery={setQuery}
      current="picked"
      drafts={new Set(drafts)}
      onPick={() => {}}
      now={NOW}
      words={phoneWords(mobileTranslate, 'en')}
      icons={headquartersIcons}
      look="hq-plus"
      scroll={(list) => <div data-list="">{list}</div>}
    />
  )
}
const mac = (drafts: ReadonlyMap<string, string>) =>
  render(
    <HeadquartersFeed
      cards={cards}
      current="picked"
      drafts={drafts}
      onPick={() => {}}
      collapsed
      notice={null}
    />
  ).container.querySelector('main')!
const phone = (drafts?: readonly string[]) => render(<Phone drafts={drafts} />).container

/** The tabs, the field's row, the filters and the list, without the attributes only a phone's keyboard reads. */
const parts = (root: Element) => {
  const nav = root.querySelector('nav[aria-label=Headquarters]')!
  const list = root.querySelector('[data-list], .overflow-y-auto')!
  return [nav, nav.nextElementSibling!, root.querySelector('[role=group]')!, list].map((part) =>
    part.innerHTML.replace(
      / (type="button"|autocapitalize="\w+"|autocorrect="\w+"|enterkeyhint="\w+")/g,
      ''
    )
  )
}
const press = (roots: readonly Element[], selector: string, at: number) =>
  roots.forEach((root) => fireEvent.click(root.querySelectorAll(selector)[at]))

it('the phone Headquarters shows the same works as the Mac', () => {
  const both = [mac(new Map([['picked', 'half a line']])), phone(['picked'])]
  const same = (where: string) => expect(parts(both[1]), where).toEqual(parts(both[0]))
  same('at first')
  expect(both[1].textContent).toContain('· Draft')
  expect(both[1].textContent).toContain('Keep one?')

  const sections = both[0].querySelectorAll('nav button').length
  expect(sections).toBe(5)
  for (let section = 0; section < sections; section++) {
    press(both, 'nav button', section)
    for (
      let filter = 0;
      filter < both[0].querySelectorAll('[role=group] button').length;
      filter++
    ) {
      press(both, '[role=group] button', filter)
      same(`section ${section}, filter ${filter}`)
    }
    press(both, '[role=group] button', 0)
  }
  press(both, 'nav button', 0)
  press(both, '[aria-expanded]', 0)
  same('with an open project')

  for (const query of ['site', 'no such work']) {
    both.forEach((root) =>
      fireEvent.change(root.querySelector('input')!, { target: { value: query } })
    )
    same(`search for ${query}`)
  }
  expect(both[1].textContent).toContain('No matching work.')
})

it('an older or a broken Mac answer costs the phone the Draft mark, never the works', () => {
  const chat = {
    key: 'k',
    group: 'done',
    worktreeId: 'w',
    paneKey: null,
    executionHostId: null,
    projectName: 'Store',
    worktreeName: 'till',
    title: 'Till',
    preview: '',
    agentType: 'claude',
    unseen: false,
    sortAt: 1,
    color: null
  }
  const read = (slug: object, drafts: object) =>
    HqChatWireListSchema.parse({
      items: [{ ...chat, ...slug }],
      publishedAt: NOW,
      board: { computedAt: NOW, rooms: [], ...drafts }
    })
  for (const list of [read({}, {}), read({ slug: 7 }, { drafts: 'picked' })]) {
    expect(list.items[0].slug).toBeUndefined()
    expect(list.board).toMatchObject({ computedAt: NOW, rooms: [] })
    const shown = phone(list.board?.drafts)
    expect(shown.textContent).toContain('Title of picked')
    expect(shown.textContent).not.toContain('Draft')
    cleanup()
  }
  const sent = read({ slug: 'store' }, { drafts: ['picked'] })
  expect(sent.items[0].slug).toBe('store')
  expect(phone(sent.board?.drafts).textContent).toContain('· Draft')
})

it("the phone work page says what the Mac's checkpoint says", () => {
  const answers = [
    { id: 'first', at: NOW - 60_000, text: 'No duplicates.', correction: false },
    { id: 'second', at: NOW, text: 'Still reserved.', correction: true }
  ]
  const reading = { scope: '#store', checkedAt: NOW, attemptedAt: NOW, reason: 'Rate limit' }
  const ask = { title: 'Release it?', source: 'Slack', open: true, pending: false, answers: [] }
  const full = work('full', {
    goal: 'Release the stock',
    decision: 'Check with QA first',
    revision: 4,
    total: 3,
    finished: 1,
    measuredAt: NOW,
    previous: { finished: 0, total: 3, at: NOW - 86_400_000 },
    connectors: ['slack'],
    review: true,
    stopped: { text: 'Report is ready.\n\nLast line.', at: NOW, closed: true },
    decisions: [
      { id: 'full', source: 'Chat', title: 'x' },
      { id: 'd', source: 'Plan', title: 'Keep the date?' }
    ],
    questions: [
      { ...ask, id: 'q1', pending: true, waitingOn: 'Ann', observedAt: NOW, answers, reading },
      { ...ask, id: 'q2', reading: { ...reading, checkedAt: null, reason: null } },
      { ...ask, id: 'q3', open: false }
    ]
  })
  const chat = { plan: null, origin: 'Chat', workId: 'chat:own', lead: 'own' }
  const works = [
    full,
    work('own', { ...chat, next: 'Project lead' }),
    work('own', { ...chat, origin: 'owner', next: 'Open chat', goal: 'Title of own' })
  ]
  for (const card of works) {
    const onMac = render(<WorkCheckpoint card={card} />).container
    const onPhone = render(
      <HeadquartersCheckpoint card={card} words={phoneWorkWords(mobileTranslate, 'en')} />
    ).container
    expect(onPhone.innerHTML).toBe(onMac.innerHTML)
    if (card === full) {
      for (const line of [
        'Last line.',
        'Plan · 1/3 steps closed',
        'Goal · Lead',
        'Next stepNext of full',
        'Last decisionCheck with QA first',
        'Lead chat · store/full',
        'No confirmed lead.',
        'Review the lead chat',
        'Keep the date?',
        'Unread answer',
        'Last read',
        'No confirmed read',
        'Closed',
        'Correction'
      ]) {
        expect(onPhone.textContent).toContain(line)
      }
    }
    cleanup()
  }
})

it("the phone's Close looks like the Mac's", () => {
  const look = (root: HTMLElement) =>
    new Set(root.querySelector('button')!.className.split(' ').sort())
  const props = { variant: 'ghost', size: 'sm', onClick: () => {}, children: 'Close' } as const
  expect(look(render(<HeadquartersPhoneButton {...props} />).container)).toEqual(
    look(render(<Button {...props} />).container)
  )
})
