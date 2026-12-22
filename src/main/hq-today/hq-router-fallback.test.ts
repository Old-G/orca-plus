import { describe, expect, it, vi } from 'vitest'
import type { HqRoute } from '../../shared/hq-router'
import {
  hqRouterDispatcherPrompt,
  hqRouterNoChatChoice,
  hqRouterNoChatMayStart,
  hqRouterTrailLines
} from '../../shared/hq-router-fallback'
import {
  hqIntakeBellItem,
  hqIntakePrompt,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import { applyNoChat, withNoChat, type HqRouterNoChatDeps } from './hq-router-fallback'

const route = (extra: Partial<HqRoute> = {}): HqRoute => ({
  target: 'new',
  targetTitle: null,
  repoId: null,
  project: null,
  level: 'new',
  how: 'model',
  why: 'Haiku: no open chat fits',
  auto: false,
  alternatives: [],
  confidence: null,
  model: 'Haiku',
  ...extra
})

const card = (extra: Partial<HqIntake> = {}): HqIntake => ({
  channel: 'D1',
  ts: '1.000001',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U1',
  venue: 'dm',
  text: 'Can you check the Acme invoice?',
  links: [],
  files: [],
  permalink: 'https://acme.slack.com/archives/D1/p1000001',
  at: 1_000,
  repoId: 'repo-acme',
  project: 'acme-shop',
  summary: 'Acme invoice',
  route: route(),
  ...extra
})

function deps(over: Partial<HqRouterNoChatDeps> = {}): HqRouterNoChatDeps & {
  started: { repoId: string | null; prompt: string }[]
  sent: [string, string][]
  marked: string[]
} {
  const started: { repoId: string | null; prompt: string }[] = []
  const sent: [string, string][] = []
  const marked: string[] = []
  return {
    started,
    sent,
    marked,
    autoOn: () => true,
    hqRepoId: () => 'repo-hq',
    gone: () => false,
    freePercent: () => 70,
    minFree: () => 40,
    start: async (repoId, prompt) => {
      started.push({ repoId, prompt })
      return { sessionId: 'chat-new', title: repoId ? 'New chat in acme-shop' : 'HQ dispatcher' }
    },
    sends: (key) =>
      sent.filter(([k]) => k === key).map(([, chat]) => ({ chat, at: 4_000, refusedAt: null })),
    recordSend: (key, chat) => sent.push([key, chat]),
    markAuto: (key) => marked.push(key),
    rewriteOutcome: vi.fn(),
    now: () => 5_000,
    ...over
  }
}

describe('no-chat pick', () => {
  it('one project → a new chat there; none or several → the HQ dispatcher', () => {
    expect(hqRouterNoChatChoice([{ repoId: 'r1', project: 'acme' }], 'hq')).toMatchObject({
      pick: 'project',
      project: { repoId: 'r1', name: 'acme' }
    })
    expect(hqRouterNoChatChoice([{ repoId: null, project: null }], 'hq').pick).toBe('hq')
    expect(
      hqRouterNoChatChoice(
        [
          { repoId: 'r1', project: 'acme' },
          { repoId: 'r2', project: 'bob' }
        ],
        'hq'
      )
    ).toMatchObject({ pick: 'hq', project: null })
    // The HQ repo is never «the project».
    expect(hqRouterNoChatChoice([{ repoId: 'hq', project: 'HQ' }], 'hq').pick).toBe('hq')
  })

  it('starts by itself only with a known free limit above the floor', () => {
    expect(hqRouterNoChatMayStart(70, 40)).toBe(true)
    expect(hqRouterNoChatMayStart(39, 40)).toBe(false)
    expect(hqRouterNoChatMayStart(null, 40)).toBe(false)
  })

  it('survives the stored card', () => {
    const placed = withNoChat(card(), deps())
    const stored = hqIntakeBellItem(placed)
    const back = readHqIntake(stored.refId ?? null)
    expect(back?.noChat).toEqual(placed.noChat)
  })
})

describe('applyNoChat', () => {
  const taken = vi.fn()
  const run = async (
    cards: Map<string, HqIntake>,
    d: HqRouterNoChatDeps,
    opts: { handled?: Set<string>; raised?: string[] } = {}
  ): Promise<Set<string>> => {
    const upgraded = new Set<string>()
    const raised = new Map((opts.raised ?? []).map((key) => [key, null] as const))
    await applyNoChat(cards, raised, upgraded, d, undefined, opts.handled, taken)
    return upgraded
  }

  it('no chat, project clear → starts a new chat in the project once, the card shows it sent', async () => {
    const d = deps()
    const cards = new Map([['k', card()]])
    await run(cards, d)
    expect(d.started).toHaveLength(1)
    expect(d.started[0].repoId).toBe('repo-acme')
    expect(cards.get('k')?.sent).toMatchObject({ chat: 'chat-new', at: 5_000 })
    expect(cards.get('k')?.noChat?.pick).toBe('project')
    expect(taken).toHaveBeenCalledTimes(1)
    expect(d.marked).toHaveLength(1)
    expect(d.rewriteOutcome).toHaveBeenCalledTimes(1)
    // A poll whose card was never saved (still new, not raised) starts nothing more: router_sends has it,
    // and the card gets its `sent` back from that record instead of the buttons.
    cards.set('k', card())
    await run(cards, d)
    expect(d.started).toHaveLength(1)
    expect(cards.get('k')?.sent).toMatchObject({ chat: 'chat-new', at: 4_000 })
  })

  it('a manual route (the tail of a question) shows its pick but starts no chat (router v4 T6h)', async () => {
    const d = deps()
    const cards = new Map([['k', card({ route: route({ manual: true, target: 'new' }) })]])
    await run(cards, d)
    expect(d.started).toHaveLength(0)
    expect(d.marked).toHaveLength(0)
    expect(cards.get('k')?.noChat).toBeDefined()
    expect(cards.get('k')?.sent).toBeUndefined()
  })

  it('a limit refusal is written on the card and in the log once, then the chat starts when the limit frees', async () => {
    const low = deps({ freePercent: () => 6.9, minFree: () => 10 })
    const cards = new Map([['k', card()]])
    const log: string[] = []
    const poll = async (d: HqRouterNoChatDeps): Promise<void> =>
      applyNoChat(cards, new Map(), new Set(), d, (_key, outcome) => log.push(outcome))
    await poll(low)
    await poll(low)
    expect(low.started).toHaveLength(0)
    expect(cards.get('k')?.noChat?.limit).toEqual({ free: 6, min: 10 })
    expect(log).toEqual(['no chat → HQ chat not started: 6% free < 10%'])
    const stored = readHqIntake(hqIntakeBellItem(cards.get('k') as HqIntake).refId ?? null)
    expect(stored?.noChat?.limit).toEqual({ free: 6, min: 10 })

    const freed = deps({ freePercent: () => 30, minFree: () => 10 })
    await poll(freed)
    expect(freed.started).toHaveLength(1)
    expect(cards.get('k')?.sent).toMatchObject({ chat: 'chat-new' })
    expect(cards.get('k')?.noChat?.limit).toBeUndefined()
  })

  it('Codex 22.12: the limit refusal stays on a review card and on a card raised the poll before', async () => {
    const low = deps({ freePercent: () => 6.9, minFree: () => 10 })
    const cards = new Map([['k', card()]])
    await applyNoChat(cards, new Map(), new Set(), low)
    await applyNoChat(cards, new Map([['k', true]]), new Set(), low)
    expect(cards.get('k')?.noChat?.limit).toEqual({ free: 6, min: 10 })
    const review = new Map([['r', unsure()]])
    await applyNoChat(
      review,
      new Map(),
      new Set(),
      deps({ triageSince: () => 0, freePercent: () => null })
    )
    expect(review.get('r')?.noChat?.limit).toEqual({ free: null, min: 40 })
  })

  it('an unknown or stale limit reading starts nothing', async () => {
    const d = deps({ freePercent: () => null })
    const cards = new Map([['k', card()]])
    await run(cards, d)
    expect(d.started).toHaveLength(0)
    expect(d.marked).toHaveLength(0)
    expect(cards.get('k')?.noChat).toBeDefined()
  })

  it('no project → the HQ dispatcher, with the dispatcher prompt', async () => {
    const d = deps()
    const cards = new Map([['k', card({ repoId: null, project: null })]])
    await run(cards, d)
    expect(d.started[0].repoId).toBeNull()
    expect(d.started[0].prompt.startsWith('Orca+')).toBe(true)
    expect(d.started[0].prompt).toContain('orca chat send')
    expect(cards.get('k')?.sent?.title).toContain('Acme invoice')
  })

  it('the chat the route named is deleted → its own project gets the new chat', async () => {
    const d = deps({ gone: (chat) => chat === 'chat-gone' })
    const gone = route({
      target: 'chat-gone',
      targetTitle: 'Old work',
      repoId: 'repo-bob',
      project: 'bob-api',
      level: 'worker',
      how: 'ref'
    })
    const cards = new Map([['k', card({ repoId: null, project: null, route: gone })]])
    await run(cards, d)
    expect(d.started[0].repoId).toBe('repo-bob')
    expect(cards.get('k')?.route?.target).toBe('new')
  })

  it('a live chat is left alone', async () => {
    const d = deps()
    const live = route({ target: 'chat-live', level: 'worker', how: 'ref' })
    const cards = new Map([['k', card({ route: live })]])
    await run(cards, d)
    expect(d.started).toHaveLength(0)
    expect(cards.get('k')?.route).toMatchObject({ target: 'chat-live' })
    expect(cards.get('k')?.noChat).toBeUndefined()
  })

  it('low limit, setting off, a card raised before, a paste, «no model answered», handled → nothing starts', async () => {
    const low = deps({ freePercent: () => 10 })
    const lowCards = new Map([['k', card()]])
    await run(lowCards, low)
    expect(low.started).toHaveLength(0)
    expect(lowCards.get('k')?.noChat?.pick).toBe('project')
    expect(lowCards.get('k')?.sent).toBeUndefined()

    const d = deps()
    const old = new Map([['k', card()]])
    expect(await run(old, d, { raised: ['k'] })).toEqual(new Set(['k']))
    expect(d.started).toHaveLength(0)
    expect(old.get('k')?.noChat).toBeDefined()
    // Placed once: a later poll leaves the same card as it is (no rewrite every half minute).
    const before = old.get('k')
    expect(await run(old, d, { raised: ['k'] })).toEqual(new Set())
    expect(old.get('k')).toBe(before)

    for (const other of [
      card({ pasted: true }),
      card({ route: route({ how: 'fallback' }) }),
      card({ via: 'mention' })
    ]) {
      await run(new Map([['k', other]]), d)
    }
    await run(new Map([['k', card()]]), deps({ autoOn: () => false }))
    await run(new Map([['k', card()]]), d, { handled: new Set(['k']) })
    expect(d.started).toHaveLength(0)
  })

  // Router A T4c (owner 21.12): only rows 1–4 of the rule table send by themselves.
  const unsure = (extra: Partial<HqIntake> = {}): HqIntake =>
    card({
      repoId: null,
      project: null,
      route: route({ how: 'question', target: 'chat-a', level: 'worker', scope: 'room-1' }),
      ...extra
    })

  it('uncertain incoming starts an HQ chat without a card', async () => {
    const d = deps({ autoOn: () => false, triageSince: () => 0 })
    const cards = new Map([['k', unsure()]])
    await run(cards, d)
    expect(d.started).toEqual([{ repoId: null, prompt: expect.stringContaining('not sure') }])
    expect(cards.get('k')).toMatchObject({ noChat: { pick: 'hq' }, sent: { chat: 'chat-new' } })
    expect(cards.get('k')?.route).toMatchObject({ target: 'new', askFirst: undefined })
    // A route sure by the table (the thread a chat works in) is left to that chat.
    const sure = new Map([
      ['s', unsure({ route: route({ how: 'thread', target: 'chat-a', scope: 'room-1' }) })]
    ])
    await run(sure, d)
    expect(d.started).toHaveLength(1)
    // Below the limit floor nothing starts: the card asks as before.
    const low = deps({ triageSince: () => 0, freePercent: () => 30 })
    const held = new Map([['k', unsure()]])
    await run(held, low)
    expect(low.started).toHaveLength(0)
    expect(held.get('k')?.sent).toBeUndefined()
  })

  it('T16: a new message that starts nothing says why in the log, once', async () => {
    const log: string[] = []
    const poll = (cards: Map<string, HqIntake>, d: HqRouterNoChatDeps): Promise<void> =>
      applyNoChat(cards, new Map(), new Set(), d, (_key, outcome) => log.push(outcome))
    const blind = deps({ autoOn: () => false, triageSince: () => 0, freePercent: () => null })
    const review = new Map([['k', unsure()]])
    await poll(review, blind)
    await poll(review, blind)
    expect(blind.started).toHaveLength(0)
    expect(log).toEqual(['no chat → HQ review not started: Claude limit unknown'])

    log.length = 0
    const restarted = deps({ triageSince: () => 2_000 })
    await poll(new Map([['m', card({ via: 'mention' })]]), restarted)
    expect(restarted.started).toHaveLength(0)
    expect(log).toEqual([
      'no chat → left on the card: arrived before the HQ review window, a mention'
    ])
  })

  it('keeps one HQ chat per author per hour', async () => {
    const appended: [string, string][] = []
    const d = deps({
      triageSince: () => 0,
      now: () => 4_000_000,
      append: async (chat, c) => {
        appended.push([chat, c.ts])
        return 'accepted'
      }
    })
    const first = unsure({ ts: '1.000001', at: 3_000_000 })
    const cards = new Map([['a', first]])
    await run(cards, d)
    expect(d.started).toHaveLength(1)
    cards.set('b', unsure({ ts: '2.000001', at: 3_500_000, text: 'And the Acme refund too?' }))
    await run(cards, d)
    expect(d.started).toHaveLength(1)
    expect(appended).toEqual([['chat-new', '2.000001']])
    expect(cards.get('b')?.sent).toMatchObject({ chat: 'chat-new' })
    // Another author, or the same one after the hour, gets a chat of its own.
    cards.set('c', unsure({ ts: '3.000001', at: 3_600_000, authorSlackId: 'U2', author: 'Bea' }))
    await run(cards, d)
    expect(d.started).toHaveLength(2)
    const later = deps({ triageSince: () => 0, now: () => 9_000_000, append: d.append })
    const old = new Map([
      [
        'a',
        {
          ...first,
          noChat: cards.get('a')?.noChat,
          sent: { chat: 'chat-new', title: null, at: 4_000_000 }
        }
      ],
      ['d', unsure({ ts: '4.000001', at: 8_900_000 })]
    ])
    await run(old, later)
    expect(later.started).toHaveLength(1)
    expect(appended).toHaveLength(1)
  })

  it('a failed start leaves the card asking', async () => {
    const d = deps({ start: async () => ({ refused: 'secret' }) })
    const cards = new Map([['k', card()]])
    await run(cards, d)
    expect(cards.get('k')?.sent).toBeUndefined()
    expect(cards.get('k')?.noChat).toBeDefined()
  })
})

describe('trail in every forward', () => {
  it('the forward names the message, the author, why this chat and the chats it went through', () => {
    const forwarded = card({
      route: route({ target: 'chat-2', why: 'We asked them: «Acme invoice?»' }),
      notMine: [{ chat: 'chat-1', title: 'Billing', reason: 'not billing' }]
    })
    const prompt = hqIntakePrompt(forwarded, { projectName: 'acme-shop', note: '' })
    expect(prompt).toContain('https://acme.slack.com/archives/D1/p1000001')
    expect(prompt).toContain('«Billing»')
    expect(prompt).not.toContain('We asked them')
  })

  it('after a refusal the first pick reason is not repeated and the refusing chat is not «sent before»', () => {
    const lines = hqRouterTrailLines({
      route: route({ why: 'First pick reason' }),
      notMine: [{ chat: 'chat-1', title: 'Billing', reason: '' }]
    })
    expect(lines.join('\n')).not.toContain('First pick reason')
    expect(lines.join('\n')).not.toContain('sent before')
    expect(lines.join('\n')).toContain('«Billing»')
  })

  it('with no refusal the route reason is the trail', () => {
    expect(hqRouterTrailLines({ route: route({ why: 'First pick reason' }) }).join('\n')).toContain(
      'First pick reason'
    )
  })

  it('no route, nothing passed → no trail lines', () => {
    expect(hqRouterTrailLines({ route: undefined })).toEqual([])
  })

  it('the dispatcher prompt keeps the forward first', () => {
    expect(hqRouterDispatcherPrompt('FORWARD').startsWith('FORWARD\n')).toBe(true)
  })
})
