import { describe, expect, it, vi } from 'vitest'
import type { HqRoute } from '../../shared/hq-router'
import { readHqRoute } from '../../shared/hq-router-model'
import { hqIntakeRouteLine, type HqIntake } from '../../shared/hq-slack-intake'
import { applyNoChat, type HqRouterNoChatDeps } from './hq-router-fallback'
import { routeToWorkCards } from './hq-card-route'

const LINK = 'https://acme.slack.com/archives/D0ANN/p1000001'
const CONTEXT = ['Me: Sent you the Acme draft yesterday', 'Ann: Thanks, looking now']
const BURST = 'Can you check the Acme invoice?\nAnd the March one too'

const route = (extra: Partial<HqRoute> = {}): HqRoute => ({
  target: 'new',
  targetTitle: null,
  repoId: null,
  project: null,
  level: 'new',
  how: 'model',
  scope: 'work',
  why: 'Haiku: no open chat fits',
  auto: false,
  alternatives: [],
  confidence: null,
  model: 'Haiku',
  dmContext: CONTEXT,
  ...extra
})

const burst = (extra: Partial<HqIntake> = {}): HqIntake => ({
  channel: 'D0ANN',
  ts: '1.000001',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U0ANN',
  venue: 'dm',
  via: 'mention',
  directRequest: true,
  text: BURST,
  links: [],
  files: [],
  permalink: LINK,
  at: 1_000,
  repoId: null,
  project: null,
  summary: 'Choose a chat or mark this message in Slack.',
  route: route(),
  ...extra
})

function noChatDeps(over: Partial<HqRouterNoChatDeps> = {}) {
  const started: { repoId: string | null; prompt: string }[] = []
  const sent: [string, string][] = []
  const deps: HqRouterNoChatDeps = {
    triageSince: () => 0,
    autoOn: () => false,
    hqRepoId: () => 'repo-hq',
    gone: () => false,
    freePercent: () => 70,
    minFree: () => 40,
    start: async (repoId, prompt) => {
      started.push({ repoId, prompt })
      return { sessionId: 'chat-hq', title: 'HQ dispatcher' }
    },
    sends: (key) =>
      sent.filter(([k]) => k === key).map(([, chat]) => ({ chat, at: 4_000, refusedAt: null })),
    recordSend: (key, chat) => sent.push([key, chat]),
    markAuto: vi.fn(),
    rewriteOutcome: vi.fn(),
    now: () => 5_000,
    ...over
  }
  return { deps, started, sent }
}

describe('T3: a not-sure DM burst opens an internal HQ chat', () => {
  it('one HQ chat with the burst, the DM context and the link; the card shows it with undo', async () => {
    const { deps, started } = noChatDeps()
    const cards = new Map([['dm-k1', burst()]])
    const upgraded = new Set<string>()
    // The card is already raised: its route came after the first poll.
    await applyNoChat(cards, new Map([['dm-k1', null]]), upgraded, deps)
    expect(started).toHaveLength(1)
    expect(started[0].repoId).toBeNull()
    expect(started[0].prompt).toContain('Can you check the Acme invoice?')
    expect(started[0].prompt).toContain('And the March one too')
    expect(started[0].prompt).toContain('Ann: Thanks, looking now')
    expect(started[0].prompt).toContain('Context only')
    expect(started[0].prompt).toContain(LINK)
    expect(started[0].prompt).toContain('Nothing was sent to the author')
    const card = cards.get('dm-k1')
    expect(card?.sent).toMatchObject({ chat: 'chat-hq', at: 5_000 })
    expect(card?.sent?.title).toMatch(/^HQ chat · /)
    expect(upgraded.has('dm-k1')).toBe(true)
    // Undo: the sent card's line offers «Wrong chat?» (the same undo a sent card always has).
    expect(card?.route && hqIntakeRouteLine(card.route, card.sent)).toContain('Wrong chat?')
    // A later poll starts nothing more.
    await applyNoChat(cards, new Map([['dm-k1', null]]), upgraded, deps)
    expect(started).toHaveLength(1)
  })

  it('a failed start is not repeated every poll', async () => {
    const { deps } = noChatDeps({ start: vi.fn(async () => ({ refused: 'launch' as const })) })
    const cards = new Map([['dm-k2', burst()]])
    await applyNoChat(cards, new Map([['dm-k2', null]]), new Set(), deps)
    await applyNoChat(cards, new Map([['dm-k2', null]]), new Set(), deps)
    expect(deps.start).toHaveBeenCalledTimes(1)
    expect(cards.get('dm-k2')?.sent).toBeUndefined()
  })

  it('an unknown limit or a pick of a live chat starts nothing', async () => {
    const low = noChatDeps({ freePercent: () => null })
    await applyNoChat(new Map([['dm-k3', burst()]]), new Map(), new Set(), low.deps)
    expect(low.started).toHaveLength(0)
    const live = noChatDeps()
    const picked = burst({ route: route({ target: 'chat-live', level: 'worker', how: 'crumb' }) })
    await applyNoChat(new Map([['dm-k4', picked]]), new Map(), new Set(), live.deps)
    expect(live.started).toHaveLength(0)
  })

  it('a direct DM card is routed once, and the route keeps the DM context through storage', async () => {
    const asked: string[] = []
    const cards = new Map([['dm-k5', burst({ route: undefined })]])
    await routeToWorkCards(
      {
        now: () => 1,
        route: async (draft) => (asked.push(draft.text), route())
      },
      cards,
      [],
      new Set(),
      new Set()
    )
    expect(asked).toEqual([BURST])
    expect(cards.get('dm-k5')?.route?.dmContext).toEqual(CONTEXT)
    expect(readHqRoute(JSON.parse(JSON.stringify(route())))?.dmContext).toEqual(CONTEXT)
  })
})

it('reserves a channel mention across overlapping polls and leaves old and disabled requests alone', async () => {
  const input = burst({
    channel: 'C100',
    venue: 'channel',
    text: 'Could you check the export?',
    route: undefined,
    permalink: null
  })
  const cards = new Map([['mention', input]])
  await routeToWorkCards(
    {
      now: () => 2_000,
      route: async () => route({ target: 'weak', level: 'worker', dmContext: undefined })
    },
    cards,
    [],
    new Set(),
    new Set()
  )
  const run = (d: HqRouterNoChatDeps) => applyNoChat(cards, new Map(), new Set(), d)
  for (const triageSince of [() => 1_001, () => null]) {
    const { deps, started } = noChatDeps({ triageSince })
    await run(deps)
    expect(started).toHaveLength(0)
  }
  const { deps, started } = noChatDeps()
  await Promise.all([run(deps), run(deps)])
  expect(started.map((start) => start.repoId)).toEqual([null])
  expect(cards.get('mention')?.sent?.chat).toBe('chat-hq')
})
