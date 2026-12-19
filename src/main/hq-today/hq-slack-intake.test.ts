import { describe, expect, it, vi } from 'vitest'
import { hqRouteNewMark, type HqRoute } from '../../shared/hq-router'
import { hqFeedModelCard } from '../../shared/hq-feed-mechanical'
import { hqIntakeBellItem, hqIntakeKey, type HqIntake } from '../../shared/hq-slack-intake'
import type { HqProjectPage } from '../../shared/hq-project-pages'
import type { PulseBellInput } from '../../shared/pulse-bell'
import {
  HQ_INTAKE_SETTLED_ACTION,
  hqIntakeOwnerHandled,
  hqIntakeLegacyRouterClose,
  hqIntakeRouterClosed,
  hqKeepLiveExternalCards,
  pollHqSlackIntake,
  type HqSlackIntakeDeps
} from './hq-slack-intake'
import { hqIntakeOfConversation } from './hq-ledger-cards'
import {
  guessHqIntake,
  hqIntakeNamedProject,
  parseHqIntakeSuggestion,
  type HqIntakeDraft
} from './hq-slack-intake-suggest'

const NOW = Date.UTC(2026, 9, 21, 18)

function draft(ts: string, overrides: Partial<HqIntakeDraft> = {}): HqIntakeDraft {
  return {
    channel: 'D0AAAAAAAAA',
    ts,
    threadTs: null,
    author: 'Анна',
    authorSlackId: 'U1',
    venue: 'dm',
    text: 'Вот реализация роутов по чату',
    links: [],
    files: [],
    permalink: null,
    at: Math.round(Number(ts) * 1000),
    ...overrides
  }
}

function page(slug: string, repoId: string): HqProjectPage {
  return { repoId, slug, title: slug, status: null, group: null, relations: [] }
}

const pages = [page('support-service', 'r1'), page('phone-bot', 'r2'), page('mcp-server-api', 'r3')]

describe('guessHqIntake', () => {
  it('takes the project a link names over the model and the author', async () => {
    expect(
      hqIntakeNamedProject(
        { text: '', links: ['https://gitlab.com/team/mcp_server_api/-/merge_requests/3'] },
        pages
      )?.slug
    ).toBe('mcp-server-api')
    const guess = await guessHqIntake(
      draft('1792600000.000100', { links: ['https://gitlab.com/team/phone-bot'] }),
      {
        pages: async () => pages,
        authorProjects: () => ['support-service'],
        generate: async () => ({
          ok: true,
          text: '{"project":"support-service","summary":"Роуты"}'
        })
      }
    )
    expect(guess).toEqual({ repoId: 'r2', project: 'phone-bot', summary: 'Роуты' })
  })

  it('falls back to the author’s project and the first line when the model fails', async () => {
    const guess = await guessHqIntake(draft('1792600000.000100'), {
      pages: async () => pages,
      authorProjects: () => ['support-service'],
      generate: async () => ({ ok: false, error: 'offline' })
    })
    expect(guess).toEqual({
      repoId: 'r1',
      project: 'support-service',
      summary: 'Вот реализация роутов по чату'
    })
  })

  it('reads only a slug from the list out of the model’s answer', () => {
    expect(parseHqIntakeSuggestion('Sure: {"project":"nope","summary":"x"}', pages)).toEqual({
      page: null,
      summary: 'x'
    })
  })
})

describe('pollHqSlackIntake', () => {
  function setup(
    drafts: HqIntakeDraft[] | null,
    raised = new Map<string, string | null>(),
    mentioned: () => Promise<HqIntakeDraft[]> = async () => [],
    complete = true
  ) {
    const synced: PulseBellInput[][] = []
    const guess = vi.fn(async () => ({
      repoId: 'r1',
      project: 'support-service',
      summary: 'Роуты'
    }))
    const deps: HqSlackIntakeDeps = {
      read: async (run) =>
        drafts === null ? null : run({ marked: async () => ({ drafts, complete }), mentioned }),
      raised: () => raised,
      guess,
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW
    }
    return { deps, synced, guess }
  }

  it('shows one mechanical channel mention before the mark, then promotes it with the latest text and project', async () => {
    const tagged = draft('1792600100.000100', {
      channel: 'COWNER',
      venue: 'channel',
      via: 'mention',
      directRequest: true,
      text: '<@UOTHER> <@UOWNER> can you check?'
    })
    const first = setup([], new Map(), async () => [tagged])
    await pollHqSlackIntake({ ...first.deps, localRequests: () => true }, { background: false })
    const initial = first.synced[0][0]
    expect(initial).toBeDefined()
    expect(hqFeedModelCard({ kind: 'hq-intake', refId: initial.refId ?? null })).toBe(false)
    const mark = draft(tagged.ts, { channel: 'COWNER', venue: 'channel', text: '<@UOWNER> update' })
    const next = setup([mark], new Map([[hqIntakeKey(mark), initial.refId ?? null]]), async () => [
      tagged
    ])
    next.deps.route = async () => ({ ...hqRouteNewMark(), how: 'model', auto: false })
    await pollHqSlackIntake(next.deps)
    expect(next.synced[0]).toHaveLength(1)
    const result = next.synced[0][0]
    expect(result.replaces).toBe(initial.dedupeKey)
    expect(JSON.parse(result.refId ?? '{}')).toMatchObject({
      project: 'support-service',
      text: mark.text,
      route: { target: 'new', auto: false }
    })
  })

  it('retains a new direct tag on reaction failure without starting a trial or retiring old cards', async () => {
    const tag = draft('1792605540.000100', {
      channel: 'COWNER',
      venue: 'channel',
      via: 'mention',
      directRequest: true
    })
    const closed = { ...tag, ts: '1792605540.000200' }
    const { deps, synced } = setup([], new Map([[hqIntakeKey(closed), JSON.stringify(closed)]]))
    const added: HqIntake[] = []
    await expect(
      pollHqSlackIntake({
        ...deps,
        localRequests: () => true,
        addDirect: (card) => void added.push(card),
        route: async () => null,
        routerPreTrial: () => expect.fail('no baseline without the first mark snapshot'),
        read: async (run) =>
          run({
            marked: () => Promise.reject(new Error('reactions unavailable')),
            mentioned: async () => [tag, tag, closed]
          })
      })
    ).rejects.toThrow('reactions unavailable')
    expect(added.map((card) => card.ts)).toEqual([tag.ts])
    expect(added[0].route).toBeUndefined()
    expect(synced).toEqual([])
  })

  it('one DM waits for a human without a model and a later owner mark upgrades the same message', async () => {
    const d = draft('1792600100.000100')
    const first = setup([], new Map(), async () => [{ ...d, via: 'mention', directRequest: true }])
    first.deps.route = async () => {
      throw new Error('no implicit routing')
    }
    expect(await pollHqSlackIntake(first.deps)).toBe(0)
    const item = first.synced[0][0]
    expect(item.title).toBe('Direct message · Анна')
    const second = setup([d], new Map([[hqIntakeKey(d), item.refId ?? null]]))
    second.deps.route = async () => ({
      ...hqRouteNewMark({ repoId: null, project: null }),
      how: 'thread',
      target: 'chat',
      auto: false
    })
    await pollHqSlackIntake(second.deps)
    expect(second.synced[0]).toHaveLength(1)
    const next = second.synced[0][0]
    expect(next.dedupeKey).toBe(item.dedupeKey)
    expect(next.replaces).toBe(item.dedupeKey)
    expect(JSON.parse(next.refId ?? '{}').route.target).toBe('chat')
    expect(JSON.parse(next.refId ?? '{}').directRequest).toBeUndefined()
  })

  it('raises each recent mark with a guessed project, and only guesses once per message', async () => {
    const known: HqIntake = {
      ...draft('1792600100.000100'),
      repoId: 'r2',
      project: 'phone-bot',
      summary: 'Уже угадано'
    }
    const old = draft(((NOW - 8 * 24 * 60 * 60_000) / 1000).toFixed(6))
    const { deps, synced, guess } = setup(
      [draft('1792600000.000100'), known, old],
      new Map([[hqIntakeBellItem(known).dedupeKey, hqIntakeBellItem(known).refId ?? null]])
    )
    expect(await pollHqSlackIntake(deps)).toBe(1)
    expect(guess).toHaveBeenCalledTimes(1)
    expect(synced[0]?.map((item) => item.title)).toEqual(['To work: Анна', 'To work: Анна'])
    expect(synced[0]?.[1]?.body).toContain('Уже угадано')
  })

  it('router trial: marks there at its start stay down, root and reply join one card, a chosen thread goes by itself', async () => {
    const before = draft('1792600000.000100')
    const root = draft('1792600200.000100')
    const reply = draft('1792600300.000100', { threadTs: '1792600200.000100' })
    const bound = draft('1792600400.000100', { channel: 'D0BBBBBBBBB' })
    const { deps, synced } = setup([before, root, reply, bound])
    const preTrial = new Set([
      hqIntakeBellItem({ ...before, repoId: null, project: null, summary: '' }).dedupeKey
    ])
    const sent: string[] = []
    const settled: string[] = []
    deps.routerPreTrial = () => preTrial
    const marks: unknown[] = []
    deps.route = async (d, opts) => (
      marks.push(opts?.mark),
      {
        target: d.channel === 'D0BBBBBBBBB' ? 'chosen' : 'worker',
        targetTitle: null,
        repoId: null,
        project: null,
        level: 'worker',
        how: d.channel === 'D0BBBBBBBBB' ? 'thread' : 'crumb',
        why: 'x',
        auto: d.channel === 'D0BBBBBBBBB',
        alternatives: [],
        confidence: null,
        model: null
      }
    )
    deps.autoSend = async (card) => (sent.push(card.ts), true)
    deps.settle = (key) => void settled.push(key)
    expect(await pollHqSlackIntake(deps)).toBe(2)
    expect(synced[0]).toHaveLength(2)
    expect(sent).toEqual(['1792600400.000100'])
    // Owner 09.12: a thread sent by itself stays up with its chat until his OK — no settle.
    expect(settled).toEqual([])
    const went = synced[0]
      .map((item) => JSON.parse(item.refId ?? '{}') as HqIntake)
      .find((card) => card.ts === '1792600400.000100')
    expect(went?.sent).toMatchObject({ chat: went?.route?.target })
    // Router v2 T4: a 👾's route is asked as a mark — the one kind the auto gate may let go by itself.
    expect(marks).toEqual([true, true])
  })

  it('T1c: a 👾 on a message whose mention card is up routes that card once, and notes each mark', async () => {
    const message = draft('1792630000.000100', { via: 'mention' })
    const mentionCard = hqIntakeBellItem({
      ...message,
      repoId: 'r1',
      project: 'support-service',
      summary: 'Уже угадано'
    })
    const raised = new Map([[mentionCard.dedupeKey, mentionCard.refId ?? null]])
    const { via: _via, ...marked } = message
    const { deps, synced, guess } = setup([marked], raised)
    const routed: string[] = []
    const notes: string[] = []
    deps.routerPreTrial = () => new Set()
    deps.route = async (d) => {
      routed.push(d.ts)
      return {
        target: 'worker',
        targetTitle: 'W · support',
        repoId: null,
        project: null,
        level: 'worker',
        how: 'crumb',
        why: 'x',
        auto: false,
        alternatives: [],
        confidence: null,
        model: null
      }
    }
    deps.noteMark = (key, outcome) => void notes.push(`${key} ${outcome}`)
    expect(await pollHqSlackIntake(deps)).toBe(0)
    expect(guess).not.toHaveBeenCalled()
    expect(routed).toEqual(['1792630000.000100'])
    const card = synced[0]?.[0]
    expect(card?.dedupeKey).toBe(mentionCard.dedupeKey)
    expect(card?.title).toBe('To work: Анна')
    expect(card?.body).toContain('«W · support»')
    // The open mention card is rewritten in place, once.
    expect(card?.replaces).toBe(mentionCard.dedupeKey)
    expect(notes).toEqual([`${mentionCard.dedupeKey} routed crumb → worker (was a mention card)`])

    // The next poll finds the routed card and does not route again.
    const next = setup([marked], new Map([[card?.dedupeKey ?? '', card?.refId ?? null]]))
    next.deps.route = deps.route
    next.deps.noteMark = deps.noteMark
    await pollHqSlackIntake(next.deps)
    expect(routed).toHaveLength(1)
    expect(next.synced[0]?.[0]?.replaces).toBeUndefined()
    expect(notes.at(-1)).toBe(`${mentionCard.dedupeKey} card up, routed`)
  })

  it('T1c: a card the bell closed by itself does not count as handled', () => {
    expect(
      hqIntakeOwnerHandled([
        { dedupeKey: 'a', doneAt: 1, doneAction: 'gone' },
        { dedupeKey: 'b', doneAt: 1, doneAction: 'seen' },
        { dedupeKey: 'c', doneAt: 1, doneAction: 'sent' },
        { dedupeKey: 'd', doneAt: null, doneAction: null }
      ])
    ).toEqual(new Set(['b', 'c']))
  })

  it('the owner’s Send is not a router settlement; the router’s own close is (Codex 03.12)', () => {
    const items = [
      { dedupeKey: 'owner', doneAt: 1, doneAction: 'sent' },
      { dedupeKey: 'router', doneAt: 1, doneAction: HQ_INTAKE_SETTLED_ACTION }
    ]
    expect(hqIntakeRouterClosed(items)).toEqual(new Set(['router']))
    expect(hqIntakeOwnerHandled(items)).toEqual(new Set(['owner', 'router']))
  })

  it('a plain `sent` the old build wrote on its own auto-close still counts, a manual Send does not (Codex 04.12)', () => {
    const items = [
      { dedupeKey: 'owner', doneAt: 1, doneAction: 'sent', refId: 'owner-card' },
      { dedupeKey: 'legacy', doneAt: 1, doneAction: 'sent', refId: 'legacy-card' }
    ]
    const settledBefore = (item: { refId?: string | null }) => item.refId === 'legacy-card'
    expect(hqIntakeRouterClosed(items, settledBefore)).toEqual(new Set(['legacy']))
    const card = { channel: 'C1', ts: '1.000001' } as HqIntake
    const done = { ...card, sent: { chat: 'a', title: null, at: 1, done: { at: 2, report: '' } } }
    expect(hqIntakeLegacyRouterClose(done, () => false)).toBe(true)
    expect(hqIntakeLegacyRouterClose(card, (key) => key === 'slack:C1:1.000001')).toBe(true)
    expect(hqIntakeLegacyRouterClose(card, () => false)).toBe(false)
  })

  it('an owner outcome in the router log outweighs a legacy `sent.done` (Codex r3)', () => {
    const card = { channel: 'C1', ts: '1.000001' } as HqIntake
    const done = { ...card, sent: { chat: 'a', title: null, at: 1, done: { at: 2, report: '' } } }
    expect(
      hqIntakeLegacyRouterClose(
        done,
        () => false,
        () => true
      )
    ).toBe(false)
    expect(
      hqIntakeLegacyRouterClose(
        done,
        () => false,
        () => false
      )
    ).toBe(true)
  })

  it('T1c: a failing route is noted, and the mark still gets its card', async () => {
    const { deps, synced } = setup([draft('1792600000.000100')])
    const notes: string[] = []
    deps.route = async () => {
      throw new Error('jev 500')
    }
    deps.noteMark = (_key, outcome) => void notes.push(outcome)
    await pollHqSlackIntake(deps)
    expect(synced[0]).toHaveLength(1)
    expect(notes).toEqual(['route failed: jev 500'])
  })

  it('raises a fresh mention and keeps its card once the search no longer returns it', async () => {
    const mention = draft('1792630000.000100', {
      channel: 'C0AAAAAAAAA',
      venue: 'channel',
      via: 'mention'
    })
    const first = setup([], new Map(), async () => [mention])
    await pollHqSlackIntake(first.deps)
    const item = first.synced[0]?.[0]
    expect(item?.title).toBe('To work: Анна mentioned you')

    // Why: a failed search must not cost the 👾 marks either.
    const later = setup(
      [draft('1792600000.000100')],
      new Map([[item?.dedupeKey ?? '', item?.refId ?? null]]),
      async () => {
        throw new Error('missing_scope')
      }
    )
    await pollHqSlackIntake(later.deps)
    expect(later.synced[0]?.map((entry) => entry.title).sort()).toEqual([
      'To work: Анна',
      'To work: Анна mentioned you'
    ])
  })

  it('keeps a raised mark the read missed only while the read is partial', async () => {
    const mark = hqIntakeBellItem({
      ...draft('1792600000.000100'),
      repoId: 'r1',
      project: 'support-service',
      summary: 'Роуты'
    })
    const raised = new Map([[mark.dedupeKey, mark.refId ?? null]])
    const partial = setup([], raised, async () => [], false)
    await pollHqSlackIntake(partial.deps)
    expect(partial.synced[0]?.map((item) => item.dedupeKey)).toEqual([mark.dedupeKey])

    const full = setup([], raised)
    await pollHqSlackIntake(full.deps)
    expect(full.synced[0]).toEqual([])
  })

  it('gives no second card to a mention that already came in as the answer to a waiting', async () => {
    const mention = draft('1792630000.000100', {
      channel: 'C0AAAAAAAAA',
      venue: 'channel',
      via: 'mention'
    })
    const { deps, synced } = setup([], new Map(), async () => [mention])
    deps.answers = () => [{ channel: 'C0AAAAAAAAA', authorSlackId: 'U1', at: mention.at + 30_000 }]
    await pollHqSlackIntake(deps)
    expect(synced[0]).toEqual([])

    // Why: a partial read of the 👾 marks must not bring the answered mention's card back.
    const raised = hqIntakeBellItem({ ...mention, repoId: null, project: null, summary: '' })
    const partial = setup(
      [],
      new Map([[raised.dedupeKey, raised.refId ?? null]]),
      async () => [],
      false
    )
    partial.deps.answers = deps.answers
    await pollHqSlackIntake(partial.deps)
    expect(partial.synced[0]).toEqual([])
  })

  it('folds a burst of one person into one card, and a later one after it was handled into its own', async () => {
    const thread = { channel: 'C0AAAAAAAAA', venue: 'channel' as const, via: 'mention' as const }
    const first = draft('1792630000.000100', { ...thread, text: 'Документы не переехали' })
    const second = draft('1792630120.000100', { ...thread, text: 'Вот эти шесть' })
    const late = draft('1792630420.000100', { ...thread, text: 'Ещё одно' })
    const burst = setup([], new Map(), async () => [second, first])
    expect(await pollHqSlackIntake(burst.deps)).toBe(1)
    expect(burst.synced[0]).toHaveLength(1)
    expect(burst.synced[0]?.[0]?.body).toContain('Вот эти шесть')

    const card = burst.synced[0]?.[0]
    const raised = () => new Map([[card?.dedupeKey ?? '', card?.refId ?? null]])
    const pending = setup([], raised(), async () => [late, second, first])
    pending.deps.pendingTurn = (entry) => entry.ts === first.ts
    await pollHqSlackIntake(pending.deps)
    expect(pending.synced[0]).toHaveLength(2)
    const again = setup([], raised(), async () => [late, second, first])
    again.deps.handled = () => new Set([card?.dedupeKey ?? ''])
    await pollHqSlackIntake(again.deps)
    expect(again.synced[0]).toHaveLength(2)
  })

  it('leaves the bell alone without a token', async () => {
    const { deps, synced } = setup(null)
    await pollHqSlackIntake(deps)
    expect(synced).toEqual([])
  })
})

describe('ledger switched on', () => {
  const row = {
    id: 'c1',
    key: 'slack:C0AAAAAAAAA:1792600000.000100',
    project: 'support-service',
    title: 'Проверить возвраты',
    lastAt: NOW - 60_000,
    messages: [
      {
        ts: '1792600000.000100',
        author: 'Анна',
        authorId: 'U1',
        text: 'Глянь возвраты',
        link: 'https://acme.slack.com/archives/C0AAAAAAAAA/p1792600000000100',
        at: NOW - 120_000
      },
      {
        ts: '1792600060.000100',
        author: 'Анна',
        authorId: 'U1',
        text: 'Анна: срочно',
        link: null,
        at: NOW - 60_000
      }
    ]
  }

  it('makes one card per conversation, keyed by its newest message and updated in place', () => {
    const intake = hqIntakeOfConversation(row)
    expect(intake).toMatchObject({
      channel: 'C0AAAAAAAAA',
      threadTs: '1792600000.000100',
      text: 'Анна: Глянь возвраты\nАнна: срочно',
      summary: 'Проверить возвраты',
      conversationId: 'c1'
    })
    const item = hqIntakeBellItem(intake as HqIntake)
    expect(item).toMatchObject({
      title: 'Анна: Проверить возвраты',
      dedupeKey: 'hq-intake:conv:c1:1792600060.000100',
      replaces: 'hq-intake:conv:c1:'
    })
    // Why: a DM talk is answered in the DM, not in a thread under its first line.
    expect(
      hqIntakeOfConversation({
        ...row,
        key: 'slack:D0AAAAAAAAA:1792600000.000100',
        messages: row.messages.map((m) => ({ ...m, link: null }))
      })?.threadTs
    ).toBeNull()
  })

  it('shows the conversation cards in place of mention cards, 👾 marks stay', async () => {
    const synced: PulseBellInput[][] = []
    const mentioned = vi.fn(async () => [draft('1792630000.000100', { via: 'mention' })])
    const oldMention: HqIntake = {
      ...draft('1792620000.000100'),
      via: 'mention',
      repoId: null,
      project: null,
      summary: 'старое'
    }
    const intake = hqIntakeOfConversation(row) as HqIntake
    await pollHqSlackIntake({
      read: async (run) =>
        run({
          marked: async () => ({ drafts: [draft('1792610000.000100')], complete: true }),
          mentioned
        }),
      raised: () =>
        new Map([
          [hqIntakeBellItem(oldMention).dedupeKey, hqIntakeBellItem(oldMention).refId ?? null]
        ]),
      guess: async () => ({ repoId: null, project: null, summary: 'метка' }),
      ledgerCards: () => [intake],
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW
    })
    expect(mentioned).not.toHaveBeenCalled()
    expect(synced[0]?.map((item) => item.title)).toEqual([
      'To work: Анна',
      'Анна: Проверить возвраты'
    ])
  })
})

describe('T7: one message, one card; every To work card gets a route once', () => {
  const route: HqRoute = {
    target: 'worker',
    targetTitle: 'W · support',
    repoId: null,
    project: null,
    level: 'worker' as const,
    how: 'model' as const,
    why: 'x',
    auto: true,
    alternatives: [],
    confidence: null,
    model: null
  }

  function base(
    marked: HqIntakeDraft[],
    mentioned: HqIntakeDraft[] = [],
    extra: Partial<HqSlackIntakeDeps> = {}
  ) {
    const synced: PulseBellInput[][] = []
    const saved = new Map<string, { route: HqRoute | null; at: number; tries: number }>()
    const routed: string[] = []
    const deps: HqSlackIntakeDeps = {
      read: async (run) =>
        run({
          marked: async () => ({ drafts: marked, complete: true }),
          mentioned: async () => mentioned
        }),
      raised: () => new Map(),
      guess: async () => ({ repoId: null, project: null, summary: 's' }),
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW,
      route: async (d) => {
        routed.push(d.ts)
        return route
      },
      routerPreTrial: () => new Set(),
      cardRoute: (key) => saved.get(key) ?? null,
      saveCardRoute: (key, r, at) =>
        void saved.set(key, { route: r, at, tries: (saved.get(key)?.tries ?? 0) + 1 }),
      ...extra
    }
    return { deps, synced, routed, saved }
  }

  it('a 👾 on the message a person answered a waiting with makes no second card (REPLY first)', async () => {
    const message = draft('1792630000.000100', { channel: 'D0BBBBBBBBB' })
    const { deps, synced, routed } = base([message])
    // The waiting names no channel (asked by hand); only the answer's own ts ties it.
    deps.answers = () => [
      { channel: null, authorSlackId: null, at: message.at + 70_000, ts: message.ts }
    ]
    await pollHqSlackIntake(deps)
    expect(synced[0]).toEqual([])
    expect(routed).toEqual([])
  })

  it('a 👾 on another message of that person stays, even right before his answer', async () => {
    const other = draft('1792630900.000100')
    const burst = draft('1792630000.000100')
    const { deps, synced } = base([other, burst])
    deps.answers = () => [
      {
        channel: 'D0AAAAAAAAA',
        authorSlackId: 'U1',
        at: burst.at + 60_000,
        ts: '1792630060.000200'
      }
    ]
    await pollHqSlackIntake(deps)
    expect(synced[0]?.map((item) => item.dedupeKey).sort()).toEqual(
      [`hq-intake:D0AAAAAAAAA:${other.ts}`, `hq-intake:D0AAAAAAAAA:${burst.ts}`].sort()
    )
  })

  it('a mention that is also marked is one card, and a repeated poll adds none', async () => {
    const message = draft('1792630000.000100', { via: 'mention' })
    const { via: _via, ...marked } = message
    const first = base([marked], [message])
    await pollHqSlackIntake(first.deps)
    expect(first.synced[0]).toHaveLength(1)
    const card = first.synced[0]?.[0]
    const again = base([marked], [message], {
      raised: () => new Map([[card?.dedupeKey ?? '', card?.refId ?? null]])
    })
    await pollHqSlackIntake(again.deps)
    expect(again.synced[0]).toHaveLength(1)
    expect(again.routed).toHaveLength(0)
  })

  it('a ledger conversation card gets its route once, proposal only, and keeps it on the next poll', async () => {
    const intake = hqIntakeOfConversation({
      id: 'c1',
      key: 'slack:C0AAAAAAAAA:1792600000.000100',
      project: null,
      title: 'Проверить возвраты',
      lastAt: NOW - 60_000,
      messages: [
        {
          ts: '1792600000.000100',
          author: 'Анна',
          authorId: 'U1',
          text: 'Глянь',
          link: null,
          at: NOW - 60_000
        }
      ]
    }) as HqIntake
    const first = base([], [], { ledgerCards: () => [intake] })
    await pollHqSlackIntake(first.deps)
    expect(first.routed).toEqual(['1792600000.000100'])
    const item = first.synced[0]?.[0]
    expect(item?.body).toContain('→ «W · support»')
    expect(JSON.parse(item?.refId ?? '{}').route.auto).toBe(false)
    await pollHqSlackIntake({ ...first.deps, sync: first.deps.sync })
    expect(first.routed).toHaveLength(1)
    expect(first.synced[1]?.[0]?.body).toContain('→ «W · support»')
  })

  it('a router that finds nothing is asked again only after the wait, and only a few times', async () => {
    const intake = hqIntakeOfConversation({
      id: 'c2',
      key: 'slack:C0AAAAAAAAA:1792600000.000100',
      project: null,
      title: 't',
      lastAt: NOW,
      messages: [
        { ts: '1792600000.000100', author: 'A', authorId: 'U1', text: 'x', link: null, at: NOW }
      ]
    }) as HqIntake
    let clock = NOW
    const calls: number[] = []
    const first = base([], [], {
      ledgerCards: () => [intake],
      now: () => clock,
      route: async () => {
        calls.push(clock)
        return null
      }
    })
    await pollHqSlackIntake(first.deps)
    await pollHqSlackIntake(first.deps)
    expect(calls).toHaveLength(1)
    clock += 31 * 60_000
    await pollHqSlackIntake(first.deps)
    expect(calls).toHaveLength(2)
    clock += 31 * 60_000
    await pollHqSlackIntake(first.deps)
    clock += 31 * 60_000
    await pollHqSlackIntake(first.deps)
    expect(calls).toHaveLength(3)
  })

  it('a plain mention card with no route gets one in place', async () => {
    const message = draft('1792630000.000100', { via: 'mention' })
    const card = hqIntakeBellItem({ ...message, repoId: null, project: null, summary: 'm' })
    const { deps, synced, routed } = base([], [], {
      raised: () => new Map([[card.dedupeKey, card.refId ?? null]])
    })
    await pollHqSlackIntake(deps)
    expect(routed).toEqual([message.ts])
    expect(synced[0]?.[0]).toMatchObject({ dedupeKey: card.dedupeKey, replaces: card.dedupeKey })
    expect(synced[0]?.[0]?.body).toContain('→ «W · support»')
  })

  function setupNew(drafts: HqIntakeDraft[], raised = new Map<string, string | null>()) {
    const synced: PulseBellInput[][] = []
    const guess = vi.fn(async () => ({
      repoId: 'r1' as string | null,
      project: 'support-service' as string | null,
      summary: 'Роуты'
    }))
    const deps: HqSlackIntakeDeps = {
      read: async (run) =>
        run({ marked: async () => ({ drafts, complete: true }), mentioned: async () => [] }),
      raised: () => raised,
      guess,
      sync: (_kind, items) => void synced.push([...items]),
      now: () => NOW
    }
    return { deps, synced, guess }
  }

  it('28.11: a 🆕 mark takes the guessed project, starts its chat by itself and settles the card', async () => {
    const { deps, synced, guess } = setupNew([draft('1792630100.000100', { newMark: true })])
    const sent: HqIntake[] = []
    const settled: string[] = []
    deps.routerPreTrial = () => new Set()
    deps.newMarkPreTrial = () => new Set()
    deps.route = async () => hqRouteNewMark()
    deps.autoSend = async (card) => (sent.push(card), true)
    deps.settle = (key) => void settled.push(key)
    expect(await pollHqSlackIntake(deps)).toBe(1)
    expect(guess).toHaveBeenCalledOnce()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      newMark: true,
      repoId: 'r1',
      project: 'support-service',
      route: { how: 'new-mark', project: 'support-service', repoId: 'r1', auto: true }
    })
    expect(settled).toHaveLength(1)
    expect(synced[0]).toHaveLength(1)
  })

  it('28.11: with no guessed project a 🆕 chat opens in HQ', async () => {
    const { deps, guess } = setupNew([draft('1792630200.000100', { newMark: true })])
    guess.mockResolvedValue({ repoId: null, project: null, summary: 'x' } as never)
    const sent: HqIntake[] = []
    deps.routerPreTrial = () => new Set()
    deps.newMarkPreTrial = () => new Set()
    deps.route = async () => hqRouteNewMark()
    deps.autoSend = async (card) => (sent.push(card), true)
    await pollHqSlackIntake(deps)
    expect(sent[0].route).toMatchObject({ how: 'new-mark', project: null, repoId: null })
    expect(sent[0].route?.why).toContain('HQ')
  })

  it('28.11: a 🆕 already there on the first run starts nothing; a later one does', async () => {
    const old = draft('1792630300.000100', { newMark: true })
    const fresh = draft('1792630400.000100', { newMark: true })
    const { deps } = setupNew([old, fresh])
    const sent: string[] = []
    deps.routerPreTrial = () => new Set()
    deps.newMarkPreTrial = () => new Set(['hq-intake:D0AAAAAAAAA:1792630300.000100'])
    deps.route = async () => hqRouteNewMark()
    deps.autoSend = async (card) => (sent.push(card.ts), true)
    await pollHqSlackIntake(deps)
    expect(sent).toEqual(['1792630400.000100'])
  })

  it('28.11: a failed chat start leaves the card up, and the next poll does not start again', async () => {
    const message = draft('1792630500.000100', { newMark: true })
    const { deps, synced } = setupNew([message])
    let starts = 0
    deps.routerPreTrial = () => new Set()
    deps.newMarkPreTrial = () => new Set()
    deps.route = async () => hqRouteNewMark()
    deps.autoSend = async () => (starts++, false)
    await pollHqSlackIntake(deps)
    expect(synced[0]).toHaveLength(1)
    const [item] = synced[0]
    const raised = new Map([[item.dedupeKey, item.refId ?? null]])
    const second = setupNew([message], raised)
    second.deps.routerPreTrial = deps.routerPreTrial
    second.deps.newMarkPreTrial = deps.newMarkPreTrial
    second.deps.route = deps.route
    second.deps.autoSend = deps.autoSend
    await pollHqSlackIntake(second.deps)
    expect(starts).toBe(1)
  })

  it('28.11: two 🆕 marks in one thread each start their own chat', async () => {
    const a = draft('1792630600.000100', { newMark: true, threadTs: '1792630600.000100' })
    const b = draft('1792630650.000100', { newMark: true, threadTs: '1792630600.000100' })
    const { deps } = setupNew([a, b])
    const sent: string[] = []
    deps.routerPreTrial = () => new Set()
    deps.newMarkPreTrial = () => new Set()
    deps.route = async () => hqRouteNewMark()
    deps.autoSend = async (card) => (sent.push(card.ts), true)
    await pollHqSlackIntake(deps)
    expect(sent).toEqual([a.ts, b.ts])
  })
})

describe('hqKeepLiveExternalCards', () => {
  const external = (ts: string, text: string): HqIntake => ({
    channel: 'gmail',
    ts,
    threadTs: null,
    author: 'Ann',
    authorSlackId: null,
    venue: 'dm',
    text,
    links: [],
    files: [],
    permalink: `https://mail.google.com/mail/#all/${ts}`,
    at: NOW,
    repoId: null,
    project: null,
    summary: text
  })
  it('keeps the live external cards only — a purged one does not come back, a new one stays', () => {
    const purged = external('letter:m1', 'Purged letter')
    const added = external('letter:m2', 'New letter')
    const cards = new Map([[hqIntakeKey(purged), purged]])
    const live = new Map([[hqIntakeKey(added), JSON.stringify(added)]])
    hqKeepLiveExternalCards(cards, live, new Set(), NOW)
    expect([...cards.keys()]).toEqual([hqIntakeKey(added)])
  })
})
