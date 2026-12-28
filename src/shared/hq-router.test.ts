import { hqRouterTopicMatch } from './hq-router-topic-match'
import { describe, expect, it } from 'vitest'
import {
  HQ_ROUTER_NEW,
  hqRouteBySignals,
  hqRouterTopicVeto,
  hqRouterChatState,
  hqRouterEligible,
  hqRouterRefs,
  hqRouterRefMatches,
  hqRouterShortlist,
  type HqRouterChat,
  type HqRouterInput
} from './hq-router'
import {
  hqRouteByModel,
  hqRouterCandidateLine,
  hqRouterFallbackAnswer,
  hqRouterJevAnswer,
  hqRouterJevBody,
  readHqRoute
} from './hq-router-model'

const NOW = 10_000_000_000

function chat(id: string, extra: Partial<HqRouterChat> = {}): HqRouterChat {
  return {
    sessionId: id,
    title: `chat ${id}`,
    project: 'acme',
    repoId: 'repo-acme',
    role: null,
    leadId: null,
    taskRef: null,
    lastReport: null,
    waitsOnAuthor: [],
    lastActivityAt: NOW - 1_000,
    ...extra
  }
}

function input(extra: Partial<HqRouterInput> = {}): HqRouterInput {
  return {
    text: 'Ann: hello',
    author: 'Ann',
    venue: 'Slack DM',
    crumb: null,
    boundChat: null,
    history: [],
    chats: [],
    now: NOW,
    ...extra
  }
}

describe('router refs', () => {
  it('finds tasks, MRs and branches, not links', () => {
    expect(
      hqRouterRefs(
        'DEV-1234 and dev-77; see !42, https://gitlab.com/acme/x/-/merge_requests/9 and branch `feat/new-export`; https://acme.example/a/b-c'
      )
    ).toEqual({ tasks: ['DEV-1234', 'DEV-77'], mrs: ['42', '9'], branches: ['feat/new-export'] })
  })
})

describe('router MR matches', () => {
  const api = 'https://git.example.com/acme/api/-/merge_requests/12'
  const match = (text: string, chats: HqRouterChat[]): string[] =>
    hqRouterRefMatches(text, chats, true).map((hit) => hit.chat.sessionId)

  it('a linked MR is matched by repository, a bare one by number', () => {
    const chats = [
      chat('web', { taskRef: 'https://github.com/acme/web/pull/12' }),
      chat('bare', { taskRef: '!12' }),
      chat('own', { project: 'API', lastReport: 'Merged MR !12' }),
      chat('api', { lastReport: `Opened ${api.toUpperCase()}#note_3` }),
      chat('longer', { taskRef: `${api}3` })
    ]
    expect(match(`see ${api}/diffs`, chats)).toEqual(['api', 'own', 'bare', 'web'])
    expect(match('see !12', chats)).toEqual(['web', 'bare', 'own', 'api'])
    expect(match(`!12, that is ${api}`, chats)).toEqual(['api', 'own', 'bare', 'web'])
    expect(match(`see ${api} and !7`, chats)).toEqual(['api', 'own', 'bare', 'web'])
  })

  it.each([
    'https://www.git.example.com/Acme/API/-/merge_requests/12',
    'http://git.example.com:8443/acme/api.git/merge_requests/12#note_1',
    'https://git.internal.example/acme/api/-/merge_requests/12'
  ])('another spelling of the same MR still holds a send to the bound chat: %s', (link) => {
    const chats = [chat('bound'), chat('work', { taskRef: api })]
    const route = hqRouteBySignals(
      input({ chats, text: `see ${link}`, boundChat: 'bound', boundByChoice: true })
    )
    expect(route).toMatchObject({ target: 'bound', autoClass: null, askFirst: true })
    expect(route?.alternatives[0]?.sessionId).toBe('work')
  })

  it('a chat of another repository does not take a linked MR as its own work', () => {
    const web = chat('web', { taskRef: 'https://github.com/acme/web/pull/12' })
    expect(hqRouteBySignals(input({ chats: [web], text: `see ${api}` }))).toBeNull()
    const own = chat('api', { taskRef: api })
    expect(hqRouteBySignals(input({ chats: [web, own], text: `see ${api}` }))).toMatchObject({
      target: 'api',
      autoClass: 'single-ref'
    })
    // The number alone may be another repository's: offered, never sent by itself.
    const bare = chat('bare', { taskRef: '!12' })
    expect(hqRouteBySignals(input({ chats: [bare], text: `see ${api}` }))).toMatchObject({
      target: 'bare',
      autoClass: null,
      askFirst: true
    })
    expect(hqRouteBySignals(input({ chats: [bare], text: 'see !12' }))).toMatchObject({
      target: 'bare',
      autoClass: 'single-ref'
    })
  })

  it('the same number under another repository is never the target, yet the model’s guess waits for Send', () => {
    const recent = Array.from({ length: 9 }, (_, n) => chat(`recent-${n}`))
    const web = chat('web', { taskRef: 'https://github.com/acme/web/pull/12', lastActivityAt: 1 })
    const asks = input({ chats: [...recent, web], text: `see ${api}` })
    expect(hqRouteBySignals(asks)).toBeNull()
    expect(hqRouterTopicVeto(asks)).toBe(true)
    expect(hqRouterShortlist(asks).map((item) => item.sessionId)).toContain('web')
    expect(hqRouterTopicVeto({ ...asks, text: 'see !12' })).toBe(false)
  })

  it('the same number under another repository holds a likely chat, not the one of the exact link', () => {
    const web = chat('web', { taskRef: 'https://github.com/acme/web/pull/12' })
    const route = (taskRef: string, over: Partial<HqRouterChat> = {}, text = `see ${api}`) => {
      const own = chat('own', { project: 'api', taskRef, ...over })
      return hqRouteBySignals(input({ chats: [web, own], text }))
    }
    expect(route('!12')).toMatchObject({ target: 'own', autoClass: null, askFirst: true })
    const done = route(api, { state: 'done' })
    expect(done).toMatchObject({ target: 'own', autoClass: 'single-ref' })
    expect(done?.askFirst).toBeUndefined()
    // A branch both chats carry proves the work the number did not.
    const branch = chat('web', { taskRef: 'fix/roll-back', lastReport: web.taskRef })
    expect(
      hqRouteBySignals(input({ chats: [branch], text: `see ${api} on fix/roll-back` }))
    ).toMatchObject({ target: 'web', how: 'ref' })
    const bound = (text: string) =>
      hqRouteBySignals(
        input({
          chats: [web, chat('own', { taskRef: api })],
          text,
          boundChat: 'own',
          boundByChoice: true
        })
      )
    expect(bound(`see ${api}`)).toMatchObject({ target: 'own', autoClass: 'thread-choice' })
    expect(bound(`see ${api} and !7`)).toMatchObject({ autoClass: null, askFirst: true })
  })

  it('links to the MR and to the same number elsewhere leave the chat unproved', () => {
    const both = chat('both', {
      taskRef: 'https://github.com/acme/web/pull/12',
      lastReport: `Waits for ${api}`
    })
    const text = `see ${api}`
    expect(hqRouteBySignals(input({ chats: [both], text }))).toMatchObject({
      target: 'both',
      autoClass: null,
      askFirst: true
    })
    const own = chat('own', { project: 'api', taskRef: '!12', lastActivityAt: 1 })
    expect(match(text, [both, own])).toEqual(['own', 'both'])
  })
})

describe('router signals', () => {
  it('a crumb wins, then a bound thread, then a named task', () => {
    const chats = [
      chat('a', { title: 'Export' }),
      chat('b', { taskRef: 'DEV-1234' }),
      chat('lead', { role: 'lead', title: 'LEAD · Export' })
    ]
    const crumbRoute = hqRouteBySignals(
      input({ chats, crumb: { chat: 'a', lead: 'lead', chatTitle: 'Export' }, boundChat: 'b' })
    )
    expect(crumbRoute).toMatchObject({ target: 'a', how: 'crumb', auto: false, level: 'worker' })
    expect(crumbRoute?.why).toContain('Breadcrumb: «Export»')
    expect(crumbRoute?.alternatives[0]?.sessionId).toBe('lead')

    expect(hqRouteBySignals(input({ chats, boundChat: 'b', boundByChoice: true }))).toMatchObject({
      target: 'b',
      how: 'thread',
      auto: false,
      autoClass: 'thread-choice'
    })
    const byRef = hqRouteBySignals(input({ chats, text: 'about DEV-1234' }))
    expect(byRef).toMatchObject({ target: 'b', how: 'ref', auto: false })
    expect(byRef?.why).toBe("DEV-1234 is «chat b»'s work")
    expect(hqRouteBySignals(input({ chats, text: 'nothing here' }))).toBeNull()
  })

  it('keeps an exact task in a renamed chat address as a suggestion through storage', () => {
    const worker = chat('worker', { address: 'acme/w-dev-321-export' })
    const chats = [
      chat('longer', { address: 'acme/w-dev-3210' }),
      chat('project', { address: 'acme-dev-321/w-inbox' }),
      chat('moved', { address: worker.address, taskRef: 'DEV-456' }),
      worker
    ]
    const route = hqRouteBySignals(input({ chats, text: 'about DEV-321' }))
    expect(route).toMatchObject({ target: 'worker', how: 'ref', autoClass: null, askFirst: true })
    expect(hqRouterRefMatches('DEV-321', chats, true).map((hit) => hit.chat.sessionId)).toEqual([
      'worker'
    ])
    const newer = chat('report', { lastReport: 'Sent DEV-321 to the worker', lastActivityAt: NOW })
    expect(hqRouteBySignals(input({ chats: [newer, worker], text: 'DEV-321' }))).toMatchObject({
      target: 'worker',
      askFirst: true
    })
    expect(readHqRoute(JSON.parse(JSON.stringify(route)))).toMatchObject({
      askFirst: true,
      auto: false
    })
    const bound = hqRouteBySignals(
      input({ chats, text: 'about DEV-321', boundChat: 'project', boundByChoice: true })
    )
    expect(bound).toMatchObject({ target: 'project', askFirst: true, autoClass: null })
    expect(bound?.alternatives[0]?.sessionId).toBe('worker')
  })

  it("a bound thread whose reply names another chat's task is not sent by itself", () => {
    const chats = [chat('a'), chat('b', { taskRef: 'DEV-1234' })]
    expect(
      hqRouteBySignals(
        input({ chats, boundChat: 'a', boundByChoice: true, text: 'also DEV-1234 please' })
      )
    ).toMatchObject({ target: 'a', how: 'thread', auto: false, autoClass: null, askFirst: true })
    expect(
      hqRouteBySignals(
        input({ chats, boundChat: 'b', boundByChoice: true, text: 'also DEV-1234 please' })
      )
    ).toMatchObject({ target: 'b', how: 'thread', auto: false, autoClass: 'thread-choice' })
  })

  it('a crumb whose chat closed goes to its Lead and says so', () => {
    const chats = [chat('lead', { role: 'lead', title: 'LEAD · Export' })]
    const route = hqRouteBySignals(
      input({ chats, crumb: { chat: 'gone', lead: 'lead', chatTitle: 'W · export' } })
    )
    expect(route).toMatchObject({ target: 'lead', level: 'lead', how: 'crumb' })
    expect(route?.why).toBe('Breadcrumb: «W · export» is closed; its Lead «LEAD · Export»')
  })

  it('a crumb to nothing open falls through', () => {
    expect(
      hqRouteBySignals(
        input({ chats: [chat('x')], crumb: { chat: 'gone', lead: null, chatTitle: null } })
      )
    ).toBeNull()
  })
})

describe('router shortlist', () => {
  it('orders open questions, history, fresh Leads, then recent, eight at most', () => {
    const chats = [
      ...Array.from({ length: 10 }, (_, i) => chat(`r${i}`, { lastActivityAt: NOW - i })),
      chat('old-lead', { role: 'lead', lastActivityAt: NOW - 10 * 86_400_000 }),
      chat('lead', { role: 'lead', lastActivityAt: NOW - 86_400_000 }),
      chat('waits', { waitsOnAuthor: ['Ann: export?'], lastActivityAt: NOW - 5_000 }),
      chat('before', { lastActivityAt: NOW - 9_000 })
    ]
    const short = hqRouterShortlist(input({ chats, history: ['before', 'closed'] }))
    expect(short.map((c) => c.sessionId)).toEqual([
      'waits',
      'before',
      'lead',
      'r0',
      'r1',
      'r2',
      'r3',
      'r4'
    ])
  })

  it('puts open chats above done ones and done above closed (Ann 👾 offered done/done/closed)', () => {
    const chats = [
      chat('closed', { state: 'closed', lastActivityAt: NOW - 1 }),
      chat('done-1', { state: 'done', lastActivityAt: NOW - 2 }),
      chat('done-2', { state: 'done', lastActivityAt: NOW - 3 }),
      chat('open-old', { state: 'open', lastActivityAt: NOW - 50_000 }),
      chat('waits-done', { state: 'done', waitsOnAuthor: ['Ann: export?'] }),
      chat('no-state', { lastActivityAt: NOW - 60_000 })
    ]
    const short = hqRouterShortlist(input({ chats }))
    expect(short.map((c) => c.sessionId)).toEqual([
      'open-old',
      'no-state',
      'waits-done',
      'done-1',
      'done-2',
      'closed'
    ])
    const route = hqRouteByModel(
      input({ chats }),
      short,
      { pick: 'closed', ranked: ['done-1'], confidence: 0.6 },
      'Jev'
    )
    expect(route.alternatives.map((a) => a.sessionId)).toEqual(['open-old', 'no-state'])
  })

  it('picks the open chat when a done one names the same task', () => {
    const chats = [
      chat('done', { state: 'done', taskRef: 'DEV-1234', lastActivityAt: NOW - 1 }),
      chat('open', { state: 'open', taskRef: 'DEV-1234', lastActivityAt: NOW - 90_000 })
    ]
    expect(hqRouteBySignals(input({ chats, text: 'about DEV-1234' }))?.target).toBe('open')
  })

  it('reads a chat as closed without a tab, open mid-turn, done otherwise', () => {
    expect(hqRouterChatState('working', false)).toBe('closed')
    expect(hqRouterChatState('waiting', true)).toBe('open')
    expect(hqRouterChatState('queued', null)).toBe('open')
    expect(hqRouterChatState('done', true)).toBe('done')
    expect(hqRouterChatState('done', null)).toBe('done')
  })

  it('tells the model which chats are done or closed', () => {
    expect(hqRouterCandidateLine(chat('a', { state: 'done' }), [])).toContain(' · done')
    expect(hqRouterCandidateLine(chat('b', { state: 'closed' }), [])).toContain(' · closed')
    expect(hqRouterCandidateLine(chat('c', { state: 'open' }), [])).not.toMatch(/done|closed/)
  })
})

describe('router shortlist, T7', () => {
  it('a chat still going comes before a finished one among the recent', () => {
    const chats = [
      chat('done-new', { state: 'done', lastActivityAt: NOW - 1 }),
      chat('going-old', { lastActivityAt: NOW - 50_000 }),
      chat('going-new', { lastActivityAt: NOW - 10 })
    ]
    expect(hqRouterShortlist(input({ chats })).map((c) => c.sessionId)).toEqual([
      'going-new',
      'going-old',
      'done-new'
    ])
  })
})

describe('router model step', () => {
  const short = [chat('a'), chat('b'), chat('c')]

  it('asks Jev one choice over the numbers and «new» = nothing fits (T11)', () => {
    const body = hqRouterJevBody(input(), short)
    const target = (body.questions as Record<string, { type: string; criteria: object }>).target
    expect(body.model).toBe('typesafe/jev-1.14')
    expect(target.type).toBe('choice')
    expect(Object.keys(target.criteria)).toEqual(['1', '2', '3', 'new'])
  })

  it('reads Jev’s pick, ranking and share', () => {
    const answer = hqRouterJevAnswer(
      { answers: { target: { choice: '2', probabilities: { '2': 0.7, new: 0.2, '1': 0.1 } } } },
      short
    )
    expect(answer).toEqual({ pick: 'b', ranked: [HQ_ROUTER_NEW, 'a'], confidence: 0.7 })
    expect(hqRouterJevAnswer({ answers: { target: { choice: '9' } } }, short)).toBeNull()
    expect(hqRouterJevAnswer('nope', short)).toBeNull()
  })

  it('a pick names the chat and the share; new offers the two best open', () => {
    const picked = hqRouteByModel(
      input({ history: ['b'] }),
      short,
      { pick: 'b', ranked: ['c'], confidence: 0.7 },
      'Jev'
    )
    expect(picked).toMatchObject({ target: 'b', how: 'model', auto: false })
    expect(picked.why).toBe("Jev picked «chat b» (70%); Ann's messages went there before")
    expect(picked.alternatives.map((a) => a.sessionId)).toEqual(['c', 'a'])

    const fresh = hqRouteByModel(
      input(),
      short,
      { pick: 'new', ranked: ['c'], confidence: 0.6 },
      'Jev'
    )
    expect(fresh).toMatchObject({ target: 'new', level: 'new', auto: false })
    expect(fresh.alternatives.map((a) => a.sessionId)).toEqual(['c', 'a'])

    expect(hqRouteByModel(input(), short, null, 'Jev')).toMatchObject({
      target: 'new',
      how: 'fallback',
      why: 'No model answered — pick a chat'
    })
  })

  it('reads the fallback model’s JSON', () => {
    expect(hqRouterFallbackAnswer('{"target": 3, "alternatives": [1, 9]}', short)).toEqual({
      pick: 'c',
      ranked: ['a'],
      confidence: null
    })
    expect(hqRouterFallbackAnswer('{"target": "new"}', short)?.pick).toBe('new')
    expect(hqRouterFallbackAnswer('no json', short)).toBeNull()
  })

  it('keeps a route through storage', () => {
    const route = hqRouteByModel(input(), short, { pick: 'a', ranked: [], confidence: 0.5 }, 'Jev')
    expect(readHqRoute(JSON.parse(JSON.stringify(route)))).toEqual(route)
    const held = readHqRoute({ ...route, askFirst: true, auto: true, sendFirst: true })
    expect(held).toMatchObject({ askFirst: true, auto: false })
    expect(held?.sendFirst).not.toBe(true)
    expect(readHqRoute({ target: 'a' })).toBeNull()
  })

  it('keeps the anchor hint of a route (router v4 T5), and drops an unreadable one', () => {
    const route = hqRouteByModel(input(), short, { pick: 'a', ranked: [], confidence: 0.5 }, 'Jev')
    const hinted = { ...route, anchor: { target: 'a', why: 'our message came from «A»' } }
    expect(readHqRoute(JSON.parse(JSON.stringify(hinted)))).toEqual(hinted)
    const none = { ...route, anchor: { target: null, why: 'no answer: no-anchor' } }
    expect(readHqRoute(JSON.parse(JSON.stringify(none)))).toEqual(none)
    expect(readHqRoute({ ...route, anchor: { target: 'a' } })).toEqual(route)
  })
})

describe('router v2 T4: auto classes on the signals', () => {
  it('each exact signal names its class, and none sends by itself before the gate', () => {
    const chats = [
      chat('a', { taskRef: 'DEV-1234' }),
      chat('b', { waitsOnAuthor: ['Is the export ready?'], waitsHere: true }),
      chat('lead', { role: 'lead' })
    ]
    const byWork = hqRouteBySignals(
      input({ chats, crumb: { chat: 'a', lead: 'lead', chatTitle: 'A', work: 'w1' } })
    )
    expect(byWork).toMatchObject({ how: 'crumb', autoClass: 'work-crumb', auto: false })
    // A crumb with no work id (a sender's crumb) and a closed work's Lead are no class.
    expect(
      hqRouteBySignals(input({ chats, crumb: { chat: 'a', lead: null, chatTitle: 'A' } }))
    ).toMatchObject({ how: 'crumb', autoClass: null })
    expect(
      hqRouteBySignals(
        input({ chats, crumb: { chat: null, lead: 'lead', chatTitle: 'A', work: 'w1' } })
      )
    ).toMatchObject({ target: 'lead', how: 'crumb', autoClass: null })
    expect(hqRouteBySignals(input({ chats }))).toMatchObject({
      target: 'b',
      how: 'question',
      autoClass: 'question',
      auto: false
    })
  })

  it('single-ref: one DEV / MR named, one live work carries it (its Lead may too)', () => {
    const lead = chat('lead', { role: 'lead', taskRef: 'DEV-1234' })
    const worker = chat('a', { taskRef: 'DEV-1234', leadId: 'lead' })
    const other = chat('c', { lastReport: 'DEV-1234 review' })
    const closed = chat('d', { taskRef: 'DEV-1234', state: 'closed' })
    const route = (chats: HqRouterChat[], text = 'about DEV-1234') =>
      hqRouteBySignals(input({ chats, text }))
    expect(route([worker, lead])).toMatchObject({ target: 'a', autoClass: 'single-ref' })
    expect(route([worker, closed])).toMatchObject({ target: 'a', autoClass: 'single-ref' })
    expect(route([worker, other])).toMatchObject({ target: 'a', how: 'ref', autoClass: null })
    expect(route([worker], 'DEV-1234 and !42')).toMatchObject({ how: 'ref', autoClass: null })
    expect(route([worker], 'DEV-1234 on feat/new-export')).toMatchObject({ autoClass: null })
    expect(route([closed], 'about DEV-1234')).toMatchObject({ target: 'd', autoClass: null })
  })

  it("topic: the author's one open topic; several topics are the model's and have none", () => {
    const chats = [chat('a'), chat('b')]
    const topic = (id: string) => ({
      chat: id,
      work: id,
      text: 'Is the export ready?',
      at: 1,
      source: 'message' as const
    })
    expect(
      hqRouteBySignals(input({ chats, topics: [topic('a')], text: 'The export is ready' }))
    ).toMatchObject({
      how: 'topic',
      autoClass: 'topic'
    })
    expect(hqRouteBySignals(input({ chats, topics: [topic('a'), topic('b')] }))).toBeNull()
  })

  it('a model pick has no class, whatever its confidence', () => {
    const short = [chat('a'), chat('b')]
    const picked = hqRouteByModel(
      input(),
      short,
      { pick: 'a', ranked: [], confidence: 0.99 },
      'Jev'
    )
    expect(picked.autoClass ?? null).toBeNull()
    expect(picked.auto).toBe(false)
    expect(readHqRoute({ ...picked, autoClass: 'topic' })?.autoClass).toBe('topic')
    expect(readHqRoute({ ...picked, autoClass: 'model' })?.autoClass).toBeUndefined()
  })
})

describe('C2 bug 9: who a message may be routed to', () => {
  it('drops a worker whose plan rows are all DONE, keeps its Lead', () => {
    const out = hqRouterEligible('thanks', [
      chat('w', { role: 'worker', finished: true }),
      chat('l', { role: 'lead', finished: true }),
      chat('open', { role: 'worker' })
    ])
    expect(out.map((c) => c.sessionId)).toEqual(['l', 'open'])
  })
  it('drops a closed chat of another task when the text names a task', () => {
    const out = hqRouterEligible('about DEV-10002 please', [
      chat('a', { role: 'worker', state: 'closed', taskRef: 'DEV-10001' }),
      chat('b', { role: 'worker', state: 'closed', taskRef: 'DEV-10002' }),
      chat('c', { role: 'worker', state: 'open', taskRef: 'DEV-10001' })
    ])
    expect(out.map((c) => c.sessionId)).toEqual(['b', 'c'])
  })
  it('does not match DEV-10001 inside DEV-100012', () => {
    const out = hqRouterEligible('about DEV-10001', [
      chat('a', { role: 'worker', state: 'closed', taskRef: 'DEV-100012' })
    ])
    expect(out).toHaveLength(0)
  })
  it('keeps closed chats when the text names no task', () => {
    const out = hqRouterEligible('hello', [
      chat('a', { role: 'worker', state: 'closed', taskRef: 'DEV-10001' })
    ])
    expect(out).toHaveLength(1)
  })
})

describe('hqRouterTopicMatch (DM burst, owner 18.12)', () => {
  const robin = chat('s', {
    title: 'LEAD · Robin 70%',
    waitsOnAuthor: ['Robin refunds: approve the order']
  })
  it('needs two shared topic words, stems included', () => {
    expect(hqRouterTopicMatch('Robin should answer the refunds without agents', robin)).toBe(true)
    expect(hqRouterTopicMatch('Robin cannot change the delivery address', robin)).toBe(false)
  })
  it('a message with too few topic words of its own cannot show another topic', () => {
    expect(hqRouterTopicMatch('ok, thanks', robin)).toBe(true)
  })
  it('keeps the chat of a signal on the shortlist when its topic does not match', () => {
    const long = input({
      text: 'warehouse access and delivery address rules for holiday boxes',
      boundChat: 'old',
      chats: [
        ...Array.from({ length: 9 }, (_, i) => chat(`n${i}`, { lastActivityAt: NOW - i })),
        chat('old', { lastActivityAt: NOW - 1_000_000 })
      ]
    })
    expect(hqRouteBySignals(long)).toBeNull()
    expect(hqRouterShortlist(long).map((c) => c.sessionId)).toContain('old')
  })
})
