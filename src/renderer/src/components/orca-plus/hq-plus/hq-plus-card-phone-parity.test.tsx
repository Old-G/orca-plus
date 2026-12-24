// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { MobileHqPlusCardView } from '../../../../../../mobile/src/hq-plus/MobileHqPlusCardView'
import { feedCards, macFeedCard } from './HqPlusFeedCards.fixture'

/** What only the Mac's window can do. */
const MAC_ONLY: Partial<Record<keyof typeof feedCards, readonly string[]>> = {
  // Opens the project and chat picker beside the feed.
  answer: ['Send to…'],
  // «Not now» lives in the window until tomorrow; with no chat, a new one about the card starts there.
  request: ['Not now', 'To chat'],
  job: ['To chat'],
  report: ['To chat']
}

const phoneCard = (card: HqPlusCard, expanded = true) => (
  <MobileHqPlusCardView
    card={card}
    dark
    flash={false}
    chat={card.sessionId ? 'Store lead' : null}
    onOpenChat={() => {}}
    onOpenLink={() => {}}
    onPress={() => {}}
    onReply={() => {}}
    text=""
    onText={() => {}}
    busy={null}
    error={null}
    expanded={expanded}
    onExpand={() => {}}
  />
)

const offered = (root: Element): string[] =>
  [...root.querySelectorAll('.hqp-opt, .hqp-go, .hqp-cc')].map(
    (button) => button.getAttribute('aria-label') ?? button.textContent?.trim() ?? ''
  )

beforeEach(() => {
  vi.stubGlobal('api', {
    runtime: { call: vi.fn(async () => ({ ok: false, error: { message: 'none' } })) },
    pulseBell: {},
    hqProjects: {
      wikiPage: vi.fn(async () => ({ ok: false, error: 'none' })),
      slackDrafts: vi.fn(async () => ({ ok: false })),
      list: vi.fn(async () => ({ ok: true, pages: [] }))
    }
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('every open card offers the same buttons on the phone and on the Mac', () => {
  const seen = Object.entries(feedCards).map(([name, card]) => {
    const macOnly = Object.entries(MAC_ONLY).find(([kind]) => kind === name)?.[1] ?? []
    const mac = offered(render(macFeedCard(card)).container)
    expect(mac, name).toEqual(expect.arrayContaining([...macOnly]))
    return {
      name,
      mac: mac.filter((label) => !macOnly.includes(label)),
      phone: offered(render(phoneCard(card)).container)
    }
  })
  const of = (side: 'mac' | 'phone') =>
    Object.fromEntries(seen.map((both) => [both.name, both[side]]))
  expect(of('mac').question).not.toHaveLength(0)
  expect(of('phone')).toEqual(of('mac'))
})
