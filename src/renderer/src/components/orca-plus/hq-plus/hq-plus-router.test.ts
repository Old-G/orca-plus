import { describe, expect, it } from 'vitest'
import type { HqRoute } from '../../../../../shared/hq-router'
import type { HqIntake } from '../../../../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import {
  hqPlusRouterCardOf,
  hqPlusRouterCards,
  hqPlusRouterChatWorktree,
  hqPlusRouterOthers,
  hqPlusRouterSendsTo,
  hqPlusRouterWhyLine,
  hqPlusWorktreeOfSession
} from './hq-plus-router'

const route = (target: string): HqRoute => ({
  target,
  targetTitle: target === 'new' ? null : `Chat ${target}`,
  repoId: 'repo',
  project: 'acme',
  level: 'worker',
  how: 'model',
  why: 'Ann wrote to this chat before',
  auto: false,
  alternatives: [],
  confidence: 0.7,
  model: 'Jev'
})

const intake = (extra: Partial<HqIntake> = {}): HqIntake => ({
  channel: 'D1',
  ts: '100.000001',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U1',
  venue: 'dm',
  text: 'the export is green',
  links: [],
  files: [],
  permalink: null,
  at: 1,
  repoId: null,
  project: null,
  summary: '',
  ...extra
})

const item = (id: string, body: HqIntake, extra: Partial<PulseInboxItem> = {}): PulseInboxItem => ({
  id,
  kind: 'hq-intake',
  title: 'To work: Ann',
  body: null,
  urgency: 'urgent',
  refKind: 'slack-message',
  refId: JSON.stringify(body),
  actions: [],
  dedupeKey: `hq-intake:${body.channel}:${body.ts}`,
  createdAt: 1,
  readAt: null,
  doneAt: null,
  doneAction: null,
  ...extra
})

describe('hqPlusRouterCards', () => {
  it('lists the routed cards and the pasted ones, newest first', () => {
    const cards = hqPlusRouterCards([
      item('marked', intake({ route: route('S1') }), { createdAt: 1 }),
      item('pasted', intake({ channel: 'text', pasted: true }), {
        createdAt: 3,
        dedupeKey: 'router:text:300.000001'
      }),
      item('link', intake({ pasted: true, route: route('S2') }), {
        createdAt: 2,
        dedupeKey: 'router:D1:200.000001'
      })
    ])
    expect(cards.map((card) => card.item.id)).toEqual(['pasted', 'link', 'marked'])
  })

  it('keeps the place OGE gave a card a later message joined', () => {
    const engine = { kind: 'oge', members: [], chat: null, trust: null, needs: 'unsure' } as const
    const cards = hqPlusRouterCards([
      item('grown', intake({ route: route('S1') }), {
        createdAt: 1,
        engine: { ...engine, members: [], lastAt: 9 }
      }),
      item('new', intake({ route: route('S1') }), { createdAt: 5 })
    ])
    expect(cards.map((card) => card.item.id)).toEqual(['grown', 'new'])
  })

  it('leaves out a mention the router never saw, a done card and other kinds', () => {
    expect(
      hqPlusRouterCards([
        item('mention', intake({ via: 'mention' })),
        // Why (T7 routes every To work card): a routed mention or ledger card keeps its own look.
        item('routed-mention', intake({ via: 'mention', route: route('S1') })),
        item('ledger', intake({ conversationId: 'c1', route: route('S1') })),
        item('done', intake({ route: route('S1') }), { doneAt: 5 }),
        item('other', intake({ route: route('S1') }), { kind: 'decision' })
      ])
    ).toEqual([])
  })
})

describe('hqPlusRouterSendsTo', () => {
  it('is the chat the router picked; a new chat waits for the owner', () => {
    expect(hqPlusRouterSendsTo(intake({ route: route('S1') }))).toBe('S1')
    expect(hqPlusRouterSendsTo(intake({ route: route('new') }))).toBeNull()
    expect(hqPlusRouterSendsTo(intake())).toBeNull()
  })
})

describe('hqPlusWorktreeOfSession', () => {
  it('finds the workspace whose tab holds the chat', () => {
    const tabs = {
      w1: [{ contentType: 'terminal', entityId: 'S1' }],
      w2: [{ contentType: 'agent-session', entityId: 'S1' }]
    }
    expect(hqPlusWorktreeOfSession(tabs, 'S1')).toBe('w2')
    expect(hqPlusWorktreeOfSession(tabs, 'S9')).toBeNull()
  })
})

describe('hqPlusRouterCardOf', () => {
  it('is the Router card for an open 👾 mark, null for a mention or nothing', () => {
    expect(hqPlusRouterCardOf(item('m', intake({ route: route('S1') })))?.item.id).toBe('m')
    expect(hqPlusRouterCardOf(item('x', intake({ via: 'mention', route: route('S1') })))).toBeNull()
    expect(hqPlusRouterCardOf(null)).toBeNull()
  })
})

describe('hqPlusRouterChatWorktree', () => {
  it('reopens a chat with no tab where the router read it (owner 26.11: a done chat takes «Send»)', () => {
    const tabs = { w2: [{ contentType: 'agent-session', entityId: 'S1' }] }
    expect(hqPlusRouterChatWorktree(tabs, 'S1', 'w9')).toBe('w2')
    expect(hqPlusRouterChatWorktree(tabs, 'S5', 'w9')).toBe('w9')
    expect(hqPlusRouterChatWorktree(tabs, 'S5', null)).toBe('')
  })
})

describe('router v2 T5: a card the router sent by itself', () => {
  const alts = (...ids: string[]) =>
    ids.map((id) => ({ sessionId: id, title: `Chat ${id}`, repoId: null }))
  it('«Wrong chat» offers neither the chat that has it nor one that said «не моё»', () => {
    const card = intake({
      route: { ...route('S1'), alternatives: alts('S2', 'S3') },
      sent: { chat: 'S2', title: 'Chat S2', at: 1 },
      notMine: [{ chat: 'S1', title: 'Chat S1', reason: 'other repo' }]
    })
    expect(hqPlusRouterOthers(card).map((other) => other.sessionId)).toEqual(['S3'])
    // A card back after two «не моё»: «Send» does not go to the pick that refused.
    expect(hqPlusRouterSendsTo({ ...card, sent: undefined })).toBeNull()
    expect(hqPlusRouterSendsTo(intake({ route: route('S1') }))).toBe('S1')
  })
})

describe('hqPlusRouterWhyLine (router v4 T5)', () => {
  const withAnchor = (target: string, anchor: HqRoute['anchor']): HqIntake =>
    intake({ route: { ...route(target), anchor } })

  it('is the router’s own why when there is no hint', () => {
    expect(hqPlusRouterWhyLine(intake({ route: route('a') }))).toBe('Ann wrote to this chat before')
    expect(hqPlusRouterWhyLine(intake())).toBeNull()
  })

  it('is the anchor chain when it found the very chat the card points at', () => {
    const why = 'our message came from «Export» → its work is «Export 2»'
    expect(hqPlusRouterWhyLine(withAnchor('a', { target: 'a', why }))).toBe(why)
  })

  it('judges by the chat that has it once the router sent it', () => {
    const base = withAnchor('a', { target: 'b', why: 'anchor chain' })
    const sent = { ...base, sent: { chat: 'b', title: null, at: 2 } }
    expect(hqPlusRouterWhyLine(sent)).toBe('anchor chain')
  })

  it('shows both when the anchor found another chat', () => {
    expect(hqPlusRouterWhyLine(withAnchor('a', { target: 'b', why: 'anchor chain' }))).toBe(
      'Ann wrote to this chat before · anchor: anchor chain'
    )
  })

  it('keeps the router’s why when the anchor found nothing', () => {
    expect(
      hqPlusRouterWhyLine(withAnchor('a', { target: null, why: 'no answer: no-anchor' }))
    ).toBe('Ann wrote to this chat before')
  })

  it('after a «not mine» the router’s why is labelled as its first pick', () => {
    const moved = { ...intake({ route: route('a') }), sent: { chat: 'b', title: null, at: 2 } }
    expect(hqPlusRouterWhyLine(moved)).toBe('first pick: Ann wrote to this chat before')
  })

  it('a refused offer with no runner-up is no proof of «here»', () => {
    const refused = {
      ...withAnchor('a', { target: 'a', why: 'anchor chain' }),
      notMine: [{ chat: 'a', title: null, reason: 'not-mine' }]
    }
    expect(hqPlusRouterWhyLine(refused)).toBe(
      'first pick: Ann wrote to this chat before · anchor: anchor chain'
    )
  })
})

it('does not use a stale worktree hint for a session present on two hosts', () => {
  const tab = { contentType: 'agent-session', entityId: 'same' }
  const hosts = { local: [tab], remote: [tab] }
  expect(hqPlusWorktreeOfSession(hosts, 'same')).toBeNull()
  expect(() => hqPlusRouterChatWorktree(hosts, 'same', 'local')).toThrow(/Several workspaces/)
})
