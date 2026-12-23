import { describe, expect, it } from 'vitest'
import { hqRouteNewMark, type HqRoute } from '../../shared/hq-router'
import { readHqIntake, hqIntakeKey, type HqIntake } from '../../shared/hq-slack-intake'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { provideHqRouterNoChat } from './hq-router-fallback'
import type { HqRouterSend } from './hq-router-send-first'
import { pollHqSlackIntake, type HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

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

describe('pollHqSlackIntake — DM bursts (router DM burst)', () => {
  const T0 = 1792600100
  const dm = (offset: number, text: string, overrides: Partial<HqIntakeDraft> = {}) =>
    draft(`${T0 + offset}.000100`, {
      channel: 'D0ANN01',
      authorSlackId: 'UK',
      author: 'Ann',
      via: 'mention',
      directRequest: true,
      text,
      ...overrides
    })

  async function cardsOf(
    mentioned: HqIntakeDraft[],
    raised = new Map<string, string | null>(),
    more: Partial<HqSlackIntakeDeps> = {}
  ) {
    const synced: PulseBellInput[][] = []
    await pollHqSlackIntake(
      {
        read: async (run) =>
          run({
            marked: async () => ({ drafts: [], complete: true }),
            mentioned: async () => mentioned
          }),
        raised: () => raised,
        guess: async () => ({ repoId: null, project: null, summary: '' }),
        sync: (_kind, items) => void synced.push([...items]),
        now: () => NOW,
        ...more
      },
      { background: true }
    )
    return (synced[0] ?? []).map((item) => JSON.parse(item.refId ?? '{}') as HqIntake)
  }

  it('one card for a burst, anchored on the first message, nothing lost', async () => {
    const cards = await cardsOf([
      dm(0, 'мне тут нужно понимание ревьювер принял или нет', {
        links: ['https://app.clickup.com/t/1']
      }),
      dm(30, 'вот к примеру таска'),
      dm(100, 'вот какие комментарии оставил ревьювер')
    ])
    expect(cards).toHaveLength(1)
    expect(cards[0].ts).toBe(`${T0}.000100`)
    expect(cards[0].text.split('\n')).toHaveLength(3)
    expect(cards[0].more).toEqual([`${T0 + 30}.000100`, `${T0 + 100}.000100`])
    expect(cards[0].links).toEqual(['https://app.clickup.com/t/1'])
  })

  it('a burst of pure noise has no card; noise mixed with text keeps one', async () => {
    expect(await cardsOf([dm(0, 'привет'), dm(10, 'вроде ок'), dm(20, '?')])).toHaveLength(0)
    const mixed = await cardsOf([dm(0, 'привет'), dm(10, 'получается сейчас будет теневой режим')])
    expect(mixed).toHaveLength(1)
    expect(mixed[0].text).toContain('привет')
  })

  it('«ok» to the thread message an open waiting asked with keeps its card; a settled one is logged', async () => {
    const root = `${T0 - 500}.000100`
    const asked = `${T0 - 60}.000100`
    const ok = dm(0, 'ок', {
      threadTs: root,
      talk: [{ ts: asked, at: (T0 - 60) * 1000, root, mine: true, text: 'Выгрузка готова.' }]
    })
    const waiting = {
      author: 'UK',
      title: 'Выгрузка',
      detail: null,
      sourceRef: `slack:D0ANN01:${root}`,
      sentMessageId: asked,
      createdAt: (T0 - 60) * 1000
    }
    const notes: string[] = []
    const noteMark = (_key: string, outcome: string) => void notes.push(outcome)
    expect(await cardsOf([ok], new Map(), { noteMark, dmWaitings: () => [waiting] })).toHaveLength(
      1
    )
    expect(notes).toEqual([])
    expect(await cardsOf([ok], new Map(), { noteMark })).toEqual([])
    expect(notes).toEqual(['no card: closing words, no open question before them'])
  })

  it('a card already shown is not taken back when its question is no longer in sight', async () => {
    const ok = dm(0, 'да', {
      talk: [
        { ts: `${T0 - 60}.000100`, at: (T0 - 60) * 1000, root: null, mine: true, text: 'Готово.' }
      ]
    })
    expect(await cardsOf([ok])).toEqual([])
    const { talk: _talk, ...card } = ok
    const raised = new Map([[hqIntakeKey(ok), JSON.stringify(card)]])
    expect(await cardsOf([ok], raised)).toHaveLength(1)
  })

  it('an unrelated top-level message from the owner does not retire a request', async () => {
    const owner = [{ at: (T0 + 60) * 1000, root: null, text: 'Спасибо!' }]
    expect(
      await cardsOf([
        dm(0, 'посмотри задачу', { ownerReplies: owner }),
        dm(30, 'вот ссылка', { ownerReplies: owner })
      ])
    ).toHaveLength(1)
  })

  it('two threads of one DM are two cards; a reply in one thread leaves the other (Codex 18.12)', async () => {
    const owner = [{ at: (T0 + 90) * 1000, root: `${T0 - 500}.000100`, text: 'Сборку проверил' }]
    const cards = await cardsOf([
      dm(0, 'по первому треду: проверь сборку', {
        threadTs: `${T0 - 500}.000100`,
        ownerReplies: owner
      }),
      dm(30, 'по второму треду: обнови доступы', {
        threadTs: `${T0 - 400}.000100`,
        ownerReplies: owner
      })
    ])
    expect(cards.map((card) => card.ts)).toEqual([`${T0 + 30}.000100`])
    expect(cards[0].more).toBeUndefined()
  })

  it('two bursts more than the gap apart are two cards', async () => {
    const cards = await cardsOf([
      dm(0, 'первый вопрос'),
      dm(20, 'и ещё'),
      dm(20 + 200, 'второй вопрос')
    ])
    expect(cards.map((card) => card.ts)).toEqual([`${T0}.000100`, `${T0 + 220}.000100`])
  })

  it('a mark on a message of a saved burst splits it out and is routed on its own (Codex 18.12)', async () => {
    const head: HqIntake = {
      ...dm(0, 'первый вопрос\nвторой вопрос'),
      repoId: null,
      project: null,
      summary: '',
      byHand: true,
      more: [`${T0 + 30}.000100`],
      lastAt: (T0 + 30) * 1000
    }
    const raised = new Map<string, string | null>([[hqIntakeKey(head), JSON.stringify(head)]])
    const marked = { ...dm(30, 'второй вопрос'), via: undefined, newMark: true }
    const outcomes: string[] = []
    const synced: PulseBellInput[][] = []
    await pollHqSlackIntake(
      {
        read: async (run) =>
          run({
            marked: async () => ({ drafts: [marked], complete: true }),
            mentioned: async () => []
          }),
        raised: () => raised,
        guess: async () => ({ repoId: null, project: null, summary: '' }),
        sync: (_kind, items) => void synced.push([...items]),
        noteMark: (_key, outcome) => void outcomes.push(outcome),
        now: () => NOW
      },
      { background: true }
    )
    expect(outcomes).not.toContain('joined a card')
    const cards = (synced[0] ?? []).map((item) => JSON.parse(item.refId ?? '{}') as HqIntake)
    const card = cards.find((entry) => entry.ts === head.ts)
    expect(card?.more).toBeUndefined()
    expect(card?.text).toBe('первый вопрос')
    // The burst came in Manual: neither half may leave by itself after the return to Auto.
    expect(card?.byHand).toBe(true)
    expect(cards.find((entry) => entry.ts === marked.ts)?.byHand).toBe(true)
  })

  function polls() {
    let now = 0
    let batch: HqIntakeDraft[] = []
    let marked: HqIntakeDraft[] = []
    const raised = new Map<string, string | null>()
    const handled = new Set<string>()
    const routes = new Map<string, { route: HqRoute | null; at: number; tries: number }>()
    const sends = new Map<string, HqRouterSend[]>()
    const deliveries: string[] = []
    const deps: HqSlackIntakeDeps = {
      read: async (run) =>
        run({
          marked: async () => ({ drafts: marked, complete: true }),
          mentioned: async () => batch
        }),
      raised: () => raised,
      handled: () => handled,
      localRequests: () => true,
      now: () => now,
      guess: async () => ({ repoId: null, project: null, summary: '' }),
      sync: (_kind, items) => {
        const wanted = new Set(items.map((item) => item.dedupeKey))
        for (const key of raised.keys()) {
          if (!wanted.has(key) && !handled.has(key)) {
            raised.delete(key)
          }
        }
        for (const item of items) {
          if (item.dedupeKey && (!raised.has(item.dedupeKey) || item.replaces)) {
            raised.set(item.dedupeKey, item.refId ?? null)
          }
        }
      },
      route: async (draft) => ({
        ...hqRouteNewMark(),
        auto: false,
        how: 'model',
        level: 'worker',
        target: draft.files.length ? 'files' : draft.text.includes('DEV-102') ? 'second' : 'first'
      }),
      routeAllowed: async () => true,
      cardRoute: (key) => routes.get(key) ?? null,
      saveCardRoute: (key, route, at) => {
        routes.set(key, { route, at, tries: 1 })
      },
      sendFirst: {
        now: () => now,
        candidate: () => true,
        ownerClosed: () => false,
        finishedTurns: () => [],
        sends: (key) => sends.get(key) ?? [],
        recordSend: (key, chat, at) => {
          sends.set(key, [{ chat, at, refusedAt: null, reason: null }])
        },
        deliver: async (chat, card) => {
          deliveries.push([chat, card.text].join(' / '))
          return true
        },
        sentBefore: () => null,
        lastSendTo: () => null,
        recordRefusal: () => {},
        rewriteOutcome: () => {},
        reopenOutcome: () => {},
        unmarkAuto: () => {}
      }
    }
    const read = async (offset: number, entries: HqIntakeDraft[], marks: HqIntakeDraft[] = []) => {
      now = (T0 + offset) * 1000
      batch = entries
      marked = marks
      await pollHqSlackIntake(deps)
      return [...raised].flatMap(([key, raw]) =>
        handled.has(key) ? [] : (readHqIntake(raw) ?? [])
      )
    }
    return { read, raised, handled, routes, sends, deliveries, deps }
  }

  it('keeps every part of an ambiguous reply manual when a later reaction marks its tail', async () => {
    const { read, raised, deps, deliveries } = polls()
    const tail = dm(8, 'Second part')
    const held = {
      ...dm(0, 'First part\nSecond part'),
      waitingReview: [],
      sourceScope: 'work',
      more: [tail.ts],
      summary: 'Choose the question'
    }
    raised.set(hqIntakeKey(held), JSON.stringify(held))
    deps.route = async () => hqRouteNewMark()
    deps.autoSend = async (card) => {
      deliveries.push(card.text)
      return true
    }
    const cards = await read(
      60,
      [],
      [{ ...tail, via: undefined, directRequest: undefined, newMark: true }]
    )
    expect(cards).toMatchObject([{ text: held.text, waitingReview: [], sourceScope: 'work' }])
    expect(deliveries).toEqual([])
  })

  it.each([['готово?'], ['?']])('accumulates a fragmented question ending with %s', async (end) => {
    const { read, routes } = polls()
    const parts = [dm(0, 'когда'), dm(8, 'будет'), dm(18, end)]
    expect(await read(0, parts.slice(0, 1))).toHaveLength(1)
    expect(await read(10, parts.slice(0, 2))).toHaveLength(1)
    expect(await read(18, parts)).toHaveLength(1)
    expect(await read(47, parts)).toHaveLength(1)
    expect(routes.size).toBe(0)
    expect(await read(48, parts)).toMatchObject([
      {
        ts: parts[0].ts,
        more: [parts[1].ts, parts[2].ts],
        route: { manual: true, auto: false }
      }
    ])
  })

  it('keeps a lone question word manual when the rest arrives after a wake', async () => {
    const { read } = polls()
    const first = dm(0, 'когда')
    const rest = dm(8, 'будет готово?')
    await read(40, [first])
    expect(await read(70, [first])).toMatchObject([{ route: { manual: true, auto: false } }])
    await read(75, [first, rest])
    expect(await read(105, [first, rest])).toMatchObject([
      { ts: first.ts, text: 'когда\nбудет готово?', route: { manual: true, auto: false } }
    ])
  })

  it('waits through a delayed middle reply and keeps the request with its source across restart', async () => {
    const { read, deps, raised, routes } = polls()
    let wake = 0
    deps.wakeDmAt = (at) => {
      wake = at
    }
    const first = dm(0, 'Задача https://app.clickup.com/t/acme-10', {
      links: ['https://app.clickup.com/t/acme-10']
    })
    const middle = dm(5, 'Материалы для проверки', { files: ['draft.pdf'] })
    const last = dm(23, 'Мне нужно понять, договор утвердили или нет')
    const start = 36.904
    const early = [last, first]
    const all = [...early, middle]
    expect(await read(start, early)).toMatchObject([{ ts: first.ts, more: [last.ts] }])
    expect(wake).toBe((T0 + start + 30) * 1000)
    await read(start + 16.096, early)
    expect(routes.size).toBe(0)
    expect(await read(start + 29, all)).toMatchObject([
      { ts: first.ts, more: [middle.ts, last.ts], files: middle.files, links: first.links }
    ])
    expect(wake).toBe((T0 + start + 59) * 1000)
    const restarted = polls()
    for (const [key, saved] of raised) {
      restarted.raised.set(key, saved)
    }
    await restarted.read(start + 30, all)
    expect(restarted.routes.size).toBe(0)
    expect(await restarted.read((wake - first.at) / 1000, all)).toMatchObject([
      { ts: first.ts, more: [middle.ts, last.ts], route: { manual: true, auto: false } }
    ])
    const after = dm(176, 'Материалы для проверки с правками из другого отдела')
    expect(await restarted.read(start + 180, [...all, after])).toMatchObject([
      { ts: first.ts, more: [middle.ts, last.ts] },
      { ts: after.ts }
    ])
    expect(await restarted.read(7201, [middle, last, after])).toMatchObject([
      { ts: first.ts, more: [middle.ts, last.ts], files: middle.files, links: first.links },
      { ts: after.ts }
    ])
  })

  it.each([
    'Мне нужно понять, договор утвердили или нет',
    'Договор утвердили?',
    'Ок, договор не готов'
  ])('keeps an uncertain follow-up for review instead of forwarding it — %s', async (text) => {
    const { read, handled, deps, deliveries } = polls()
    const first = dm(0, 'Согласование договора')
    const next = dm(60, text)
    await read(0, [first])
    handled.add(hqIntakeKey(first))
    deps.ownerChoice = () => 'chosen'
    await read(60, [first, next])
    expect(await read(90, [first, next])).toMatchObject([
      { ts: next.ts, text, route: { manual: true, auto: false } }
    ])
    expect(deliveries).toEqual([])
  })

  it('stops collecting by the 90-second deadline, even as the fifth word arrives', async () => {
    const { read, routes } = polls()
    const start = 40
    const words = ['прошу', 'сохранить', 'этот', 'новый', 'отчёт'].map((word, i) =>
      dm(i * 22, word)
    )
    for (let i = 1; i <= words.length; i++) {
      expect(await read(start + (i - 1) * 22, words.slice(0, i))).toHaveLength(1)
    }
    expect(routes.size).toBe(0)
    expect(await read(start + 90, words)).toMatchObject([
      { text: 'прошу\nсохранить\nэтот\nновый\nотчёт', route: { target: 'first' } }
    ])
    await read(start + 125, words)
    expect(routes.size).toBe(1)
  })

  it('starts one HQ review per distinct request after quiet', async () => {
    const { read, deps } = polls()
    const starts: string[] = []
    const parts = ['пожалуйста', 'проверь', 'этот', 'новый', 'счёт'].map((word, i) =>
      dm(200 + i * 4, word)
    )
    deps.route = async () => ({ ...hqRouteNewMark(), how: 'model', auto: false, scope: 'work' })
    provideHqRouterNoChat({
      triageSince: () => 0,
      autoOn: () => false,
      hqRepoId: () => null,
      gone: () => false,
      start: async (_repo, _prompt, card) => {
        starts.push(card.text)
        return { sessionId: 'internal', title: 'Acme' }
      },
      freePercent: () => 100,
      minFree: () => 0,
      sends: (key) => deps.sendFirst?.sends(key) ?? [],
      recordSend: (key, chat, at) => deps.sendFirst?.recordSend(key, chat, at),
      markAuto: () => {},
      rewriteOutcome: () => {},
      now: deps.now
    })
    try {
      await read(210, parts.slice(0, 3))
      await read(216, parts)
      await read(245, parts)
      expect(starts).toEqual([])
      expect(await read(246, parts)).toMatchObject([{ sent: { chat: 'internal' } }])
      await read(250, parts)
      await read(302, [...parts, dm(265, 'Когда релиз?')])
      await read(340, [...parts, dm(265, 'Когда релиз?')])
      expect(starts).toEqual(['пожалуйста\nпроверь\nэтот\nновый\nсчёт', 'Когда релиз?'])
    } finally {
      provideHqRouterNoChat(undefined)
    }
  })

  it.each([
    ['мне нужен доступ', 'разберусь'],
    ['не забудь про отчёт', 'вижу'],
    ['сайт лежит', 'странно'],
    ['у меня нет доступа', 'разберусь'],
    ['встреча через час', 'вижу'],
    ['посмотри договор', 'ща чекну'],
    ['любопытно стало )', 'понятно)'],
    ['вот новый счёт', null]
  ])('«%s», the owner wrote back «%s»: his card, and the router stays out', async (said, reply) => {
    const { read, deps } = polls()
    const auto: string[] = []
    const route = async () => {
      auto.push('route')
      return { ...hqRouteNewMark(), how: 'model' as const, auto: false, scope: 'work' }
    }
    Object.assign(deps, { route, taken: () => void auto.push('mark') })
    provideHqRouterNoChat({
      triageSince: () => 0,
      autoOn: () => false,
      hqRepoId: () => null,
      gone: () => false,
      start: async () => {
        auto.push('chat')
        return { sessionId: 'internal', title: 'Acme' }
      },
      freePercent: () => 100,
      minFree: () => 0,
      sends: () => [],
      recordSend: () => {},
      markAuto: () => {},
      rewriteOutcome: () => {},
      now: deps.now
    })
    const line = (at: number, text: string, mine: boolean) => ({
      ts: `${T0 + at}.000100`,
      at: (T0 + at) * 1000,
      root: null,
      mine,
      ...(mine ? { hand: true } : {}),
      text
    })
    const talk = [
      line(-20, 'привет', true),
      line(0, said, false),
      ...(reply ? [line(30, reply, true)] : [])
    ]
    const hers = [dm(0, said, { talk })]
    try {
      expect(await read(599, hers)).toEqual([])
      for (const at of [600, 640, 700, 900]) {
        expect(await read(at, hers)).toMatchObject([{ text: said }])
      }
      expect(auto.length > 0).toBe(reply === null)
    } finally {
      provideHqRouterNoChat(undefined)
    }
  })

  it('refreshes a proposal after an edit, keeping the anchor as it leaves search', async () => {
    const { read } = polls()
    const head = dm(0, 'Посмотри отчёт')
    const detail = dm(120, 'Вот DEV-102')
    await read(0, [head])
    expect(await read(45, [head])).toMatchObject([{ route: { target: 'first' } }])
    await read(120, [detail])
    expect(await read(150, [detail])).toMatchObject([{ ts: head.ts, route: { target: 'second' } }])
    const edit = { ...detail, files: ['report.csv'] }
    expect(await read(7220, [edit])).toMatchObject([
      {
        ts: head.ts,
        more: [detail.ts],
        text: 'Посмотри отчёт\nВот DEV-102',
        files: ['report.csv'],
        route: { target: 'files' }
      }
    ])
    expect(await read(7230, [edit])).toHaveLength(1)
  })

  it('separates two tickets on the second poll, even with an open waiting in the DM', async () => {
    const { read, deps } = polls()
    const first = dm(0, 'Проверь DEV-101')
    const next = dm(110, 'Проверь DEV-102')
    deps.dmWaitings = () => [
      {
        author: first.authorSlackId,
        title: 'DEV-101',
        detail: null,
        sourceRef: 'slack:D0ANN01:1792600000.000100',
        createdAt: first.at - 10_000
      }
    ]
    await read(0, [first])
    await read(30, [first])
    await read(110, [first, next])
    const cards = await read(145, [first, next])
    expect(cards.map((card) => [card.ts, card.route?.target, !!card.route?.manual])).toEqual([
      [first.ts, 'first', true],
      [next.ts, 'second', false]
    ])
    deps.answers = () => [
      {
        channel: first.channel,
        ts: '1792600125.000100',
        parts: [first.ts],
        at: first.at + 25_000,
        authorSlackId: first.authorSlackId
      }
    ]
    expect(await read(160, [first, next])).toMatchObject([{ ts: next.ts }])
  })

  it('keeps each question up across polls until its own reply arrives', async () => {
    const { read } = polls()
    const first = dm(0, 'Когда релиз?')
    const next = dm(10, 'Доступ готов?')
    expect(await read(45, [first, next])).toHaveLength(2)
    const ownerReplies: NonNullable<HqIntakeDraft['ownerReplies']> = [
      { at: first.at + 50_000, root: null, text: 'Спасибо!' }
    ]
    expect(await read(70, [{ ...first, ownerReplies }, next])).toHaveLength(2)
    ownerReplies.push({ at: first.at + 80_000, root: next.ts, text: 'Доступ выдал' })
    expect(await read(90, [{ ...first, ownerReplies }, next])).toMatchObject([{ ts: first.ts }])
  })

  it('delivers only new parts once to the confirmed chat, never a new question', async () => {
    const { read, deps, handled, deliveries } = polls()
    const first = dm(0, 'Проверь DEV-101')
    const detail = dm(60, 'Вот подробности по DEV-101')
    const file = dm(70, '', { files: ['report.csv'] })
    await read(35, [first])
    handled.add(hqIntakeKey(first))
    deps.ownerChoice = () => 'chosen'
    expect(await read(80, [first, detail, file])).toHaveLength(1)
    expect(await read(110, [first, detail, file])).toHaveLength(0)
    expect(await read(130, [detail, file])).toHaveLength(0)
    await read(140, [dm(106, 'Когда релиз?')])
    expect(await read(170, [dm(106, 'Когда релиз?')])).toMatchObject([{ route: { manual: true } }])
    expect(deliveries).toEqual(['chosen / Вот подробности по DEV-101\n'])
  })

  it('offers a previous chat without sending when its choice is unconfirmed or no longer allowed', async () => {
    const { read, handled, deps, deliveries } = polls()
    const first = dm(0, 'Проверь DEV-101')
    const detail = dm(60, 'Вот лог по DEV-101')
    await read(0, [first])
    await read(35, [first])
    handled.add(hqIntakeKey(first))
    await read(60, [first, detail])
    expect(await read(100, [first, detail])).toMatchObject([
      { route: { manual: true, target: 'first' } }
    ])
    deps.ownerChoice = () => 'blocked'
    deps.routeAllowed = async (card, target) =>
      target !== 'blocked' && card.route?.target !== 'blocked'
    expect(await read(115, [detail])).toMatchObject([{ route: { manual: true, target: 'first' } }])
    expect(deliveries).toEqual([])
  })

  it('carries the verified source of an early owner choice before any suggestion was saved', async () => {
    const { read, raised, handled, deps, deliveries } = polls()
    const head = dm(0, 'Review DEV-101')
    const detail = dm(60, 'Вот подробности по DEV-101')
    const key = hqIntakeKey(head)
    raised.set(
      key,
      JSON.stringify({ ...head, sourceScope: 'work', project: null, repoId: null, summary: '' })
    )
    handled.add(key)
    deps.ownerChoice = () => 'chosen'
    deps.routeAllowed = async (card, target) =>
      target === 'chosen' && (card.route?.scope ?? card.sourceScope) === 'work'
    expect(await read(60, [head, detail])).toHaveLength(1)
    expect(await read(105, [head, detail])).toHaveLength(0)
    expect(deliveries).toEqual(['chosen / Вот подробности по DEV-101'])
  })

  it('holds a continuation when the owner changes chats during the final scope check', async () => {
    const { read, handled, deps, sends } = polls()
    const head = dm(0, 'Review DEV-101')
    await read(35, [head])
    handled.add(hqIntakeKey(head))
    let choice = 'first'
    deps.ownerChoice = () => choice
    deps.sendFirst!.deliver = async (_chat, _card, current) => {
      choice = 'second'
      return current?.() ?? true
    }
    const detail = dm(60, 'Вот подробности по DEV-101')
    await read(65, [head, detail])
    const cards = await read(110, [head, detail])
    expect(choice).toBe('second')
    expect(sends.size).toBe(0)
    expect(cards).toMatchObject([{ route: { manual: true } }])
  })

  it('keeps a late middle fragment separate when the owner already sent both ends', async () => {
    const { read, handled, deps, deliveries } = polls()
    const head = dm(0, 'Check DEV-101')
    const last = dm(14, 'Here are the details for DEV-101')
    const middle = dm(8, 'Attachment for DEV-101')
    expect(await read(15, [head, last])).toMatchObject([{ ts: head.ts, more: [last.ts] }])
    handled.add(hqIntakeKey(head))
    deps.ownerChoice = () => 'chosen'
    const visible = [head, middle, last]
    expect(await read(20, visible)).toMatchObject([{ ts: middle.ts }])
    const after = await read(51, visible)
    expect(after).toMatchObject([
      {
        ts: middle.ts,
        text: middle.text,
        route: { manual: true, auto: false }
      }
    ])
    expect(after[0].route?.sendFirst).toBeFalsy()
    expect(deliveries).toEqual([])
  })

  it('keeps a new question separate after an early manual choice', async () => {
    const { read, handled, deps, deliveries } = polls()
    const head = dm(0, 'Check DEV-101')
    const ask = dm(10, 'When will DEV-101 be ready?')
    await read(0, [head])
    handled.add(hqIntakeKey(head))
    deps.ownerChoice = () => 'chosen'
    await read(12, [head, ask])
    expect(await read(42, [head, ask])).toMatchObject([
      { ts: ask.ts, text: ask.text, route: { manual: true, auto: false } }
    ])
    expect(deliveries).toEqual([])
  })

  it('an explicit mark during collection is routed immediately on its own', async () => {
    const { read } = polls()
    const first = dm(0, 'Проверь DEV-101')
    await read(1, [first])
    const mark = { ...first, directRequest: undefined, via: undefined }
    expect(await read(3, [first], [mark])).toMatchObject([
      { ts: first.ts, route: { target: 'first' } }
    ])
  })

  it('channel messages are not folded', async () => {
    const channel = (offset: number) =>
      dm(offset, `<@UOWNER> вопрос ${offset}`, { channel: 'C0CHAN', venue: 'channel' })
    expect(await cardsOf([channel(0), channel(10)])).toHaveLength(2)
  })
})
