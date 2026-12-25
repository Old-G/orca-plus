// @vitest-environment happy-dom

import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { summarizeHqPlusReport } from '../../../../../shared/hq-plus-screen'
import { MobileHqPlusCardView } from '../../../../../../mobile/src/hq-plus/MobileHqPlusCardView'
import { feedCards, macFeedCard } from './HqPlusFeedCards.fixture'

/** What only the Mac's window can do. */
const MAC_ONLY: Partial<Record<keyof typeof feedCards, readonly string[]>> = {
  // Opens the project and chat picker beside the feed.
  answer: ['Send to…'],
  // «Not now» lives in the window until tomorrow.
  request: ['Not now']
}
const REPORT = '# Day\n\n## Decide\n\n| № | What |\n|---|---|\n| 1 | one |\n| 3 | three |\n'
const REPORT_PATH = feedCards.report.inbox?.refId ?? ''

const phoneCard = (card: HqPlusCard, expanded = true) => (
  <MobileHqPlusCardView
    card={card}
    t={translate}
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
    proposals={
      card === feedCards.report ? summarizeHqPlusReport(REPORT, REPORT_PATH).proposals : undefined
    }
  />
)

/** Every way out of the card, in its order; the source stands in the Mac's head and in the phone's row. */
const offered = (root: Element): string[] => {
  for (const key of root.querySelectorAll('kbd')) {
    key.remove()
  }
  const labels = [...root.querySelectorAll('.hqp-opt, .hqp-go, .hqp-cc, .hqp-source')].map(
    (button) => button.getAttribute('aria-label') ?? button.textContent?.trim() ?? ''
  )
  const source = (label: string): boolean => label.startsWith('Open in ')
  return [...labels.filter((label) => !source(label)), ...labels.filter(source)]
}

beforeEach(() => {
  vi.stubGlobal('api', {
    runtime: { call: vi.fn(async () => ({ ok: false, error: { message: 'none' } })) },
    pulseBell: {},
    hqProjects: {
      wikiPage: vi.fn(async (path: string) =>
        path === REPORT_PATH ? { ok: true, markdown: REPORT } : { ok: false, error: 'none' }
      ),
      slackDrafts: vi.fn(async () => ({ ok: false })),
      list: vi.fn(async () => ({ ok: true, pages: [] }))
    }
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('every open card offers the same buttons on the phone and on the Mac', async () => {
  const read = render(macFeedCard(feedCards.report))
  await waitFor(() => expect(read.container.textContent).toContain('Accept 1, 3'))
  const seen = Object.entries(feedCards).map(([name, card]) => {
    const macOnly = Object.entries(MAC_ONLY).find(([kind]) => kind === name)?.[1] ?? []
    const drawn = name === 'report' ? read : render(macFeedCard(card))
    const mac = offered(drawn.container)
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

it('a request waits folded in both, and a card says the same words', () => {
  const words = (root: Element): string[] =>
    [...root.querySelectorAll('.hqp-q, .hqp-said, .hqp-said-ctx, .hqp-rep, .hqp-text')].map(
      (part) => part.textContent ?? ''
    )
  for (const [name, card] of Object.entries(feedCards)) {
    // The report's rows are read from its file, which only the Mac's card does.
    if (card.type !== 'report') {
      expect(words(render(phoneCard(card)).container), name).toEqual(
        words(render(macFeedCard(card)).container)
      )
    }
  }
  expect(offered(render(phoneCard(feedCards.request, false)).container)).toEqual(
    offered(render(macFeedCard(feedCards.request, false)).container)
  )
})
