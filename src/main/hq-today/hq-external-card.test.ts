// Owner 10.12: Router cards for ClickUp, mail and GitLab — «✓ went to <chat>» and «Where to?».
import { describe, expect, it } from 'vitest'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { hqIntakeBellItem, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import type { HqAiCardDeps } from './hq-ai-marks-card'
import { hqChatSendSourceCard, raiseHqAgentSourceCard } from './hq-agent-source-card'
import {
  hqExternalAskCard,
  hqExternalSentCard,
  type HqExternalCardDeps,
  type HqExternalSource
} from './hq-external-card'
import { hqTaskChatRoute } from './hq-task-chat-route'
import { PulseDb } from '../orca-plus/pulse/pulse-db'

const CLICKUP = 'https://app.clickup.com/t/31632516/DEV-123?comment=900'
const GITLAB = 'https://gitlab.com/acme/app/-/merge_requests/12#note_77'
const GMAIL = 'https://mail.google.com/mail/?authuser=owner%40acme.example#all/letter-1'

type Item = PulseBellInput & { id: string; done: boolean }

/** A card board and a small model that answers «work» unless the text is small talk. */
function board(model: (prompt: string) => string | null = workUnlessThanks) {
  const items: Item[] = []
  const asked: string[] = []
  const deps: HqExternalCardDeps = {
    cards: (includeDone) =>
      items
        .filter((item) => includeDone || !item.done)
        .map((item) => ({
          id: item.id,
          refId: item.refId ?? null,
          dedupeKey: item.dedupeKey ?? null
        })),
    add: (item) => items.push({ ...item, id: `i${items.length}`, done: false }),
    retire: (id) => {
      const item = items.find((entry) => entry.id === id)
      if (item) {
        item.done = true
      }
    },
    rewrite: (id, item) => {
      const index = items.findIndex((entry) => entry.id === id)
      items[index] = { ...items[index]!, ...item }
    },
    chatTitle: (chat) => (chat === 's1' ? 'DEV-123 chat' : chat === 'lead' ? 'Lead chat' : null),
    ask: async (prompt) => {
      asked.push(prompt)
      return model(prompt)
    },
    noteCheck: () => 1,
    now: () => 5_000
  }
  const card = (index = 0): HqIntake => readHqIntake(items[index]?.refId ?? null)!
  return { deps, items, asked, card }
}

function workUnlessThanks(prompt: string): string {
  const said = /1\. """([\s\S]*?)"""/.exec(prompt)?.[1] ?? ''
  return /спасибо|^ok\b/i.test(said) ? '{"work": null}' : '{"work": 1}'
}

const source = (over: Partial<HqExternalSource> = {}): HqExternalSource => ({
  link: CLICKUP,
  author: 'Bob',
  text: 'The export breaks on empty rows, please fix',
  label: 'DEV-123: export',
  at: 1_000,
  ...over
})

describe('«✓ went to <chat>» for an item Orca+ passed on', () => {
  it('a ClickUp answer to a waiting gets a card with its chat and the DEV link', async () => {
    const b = board()
    expect(
      await hqExternalSentCard(b.deps, source(), 's1', { via: 'forward', question: 'Why?' })
    ).toBe('added')
    const card = b.card()
    expect(card.sent).toMatchObject({ chat: 's1', title: 'DEV-123 chat' })
    expect(card.channel).toBe('clickup')
    expect(card.permalink).toBe(CLICKUP)
    expect(card.source).toBe('DEV-123: export')
    expect(card.aiVia).toBe('forward')
    expect(b.items[0]!.title).toBe('✓ Bob → DEV-123 chat')
    expect(b.asked[0]).toContain('ClickUp comments')
  })

  it('«спасибо» makes no card (the delivery itself is not the card’s business)', async () => {
    const b = board()
    expect(
      await hqExternalSentCard(b.deps, source({ text: 'спасибо!' }), 's1', { via: 'forward' })
    ).toBe('not-work')
    expect(b.items).toEqual([])
  })

  it('no card when the small model fails', async () => {
    const b = board(() => null)
    expect(await hqExternalSentCard(b.deps, source(), 's1', { via: 'forward' })).toBe(
      'check-failed'
    )
    expect(b.items).toEqual([])
  })

  it('an MR comment gets a GitLab card', async () => {
    const b = board()
    const note = source({ link: GITLAB, label: '!12 timeout', authorId: 'ann' })
    await hqExternalSentCard(b.deps, note, 's1', { via: 'forward' })
    expect(b.card()).toMatchObject({
      channel: 'gitlab',
      ts: 'note:77',
      source: '!12 timeout',
      authorId: 'ann'
    })
    expect(b.asked[0]).toContain('GitLab comments')
  })

  it('the same comment again makes no second card', async () => {
    const b = board()
    await hqExternalSentCard(b.deps, source(), 's1', { via: 'forward' })
    expect(await hqExternalSentCard(b.deps, source(), 's1', { via: 'forward' })).toBe('kept')
    expect(b.items).toHaveLength(1)
  })
})

describe('«Where to?» for an item no chat has', () => {
  const observed = () =>
    source({
      link: 'https://app.clickup.com/t/acme?comment=q',
      author: 'Ann',
      sourceAccount: 'original',
      current: () => true
    })
  const room = {
    key: 'acme-room',
    room: 'work',
    projects: ['acme'],
    repos: [],
    projectOfRepo: new Map<string, string>(),
    placeProject: null,
    watchedLead: null,
    dmHistory: false
  }

  it('records one scoped HQ delivery for a new request and never restarts it on refresh', async () => {
    const b = board()
    const fresh = observed()
    const handed: string[] = []
    b.deps.scopeOf = async () => ({ ...room, dmHistory: true })
    b.deps.triage = async (request, current) => {
      if (current()) {
        handed.push(request.route?.scope ?? 'missing')
      }
      return { ...request, sent: { title: 'HQ', chat: 'first', at: 5000 } }
    }
    await hqExternalAskCard(b.deps, fresh, () => null, new Set())
    await hqExternalAskCard(b.deps, fresh, () => null, new Set(), true)
    expect(handed).toEqual(['acme-room'])
    expect(b.card().sent?.chat).toBe('first')
  })

  it.each([true, false])(
    'a queued delivery keeps its project only while the card still waits: %s',
    async (waits) => {
      const b = board()
      b.deps.scopeOf = async () => ({ ...room, dmHistory: true })
      b.deps.triage = async (request) => {
        if (waits) {
          const [item] = b.items
          item.refId = JSON.stringify({ ...b.card(), deliveryPending: true })
        }
        return {
          ...request,
          project: 'acme',
          repoId: 'r1',
          noChat: { pick: 'hq', project: null, why: '' },
          deliveryPending: true
        }
      }
      await hqExternalAskCard(b.deps, observed(), () => null, new Set())
      expect(b.card().project).toBe(waits ? 'acme' : null)
      expect(!!b.card().deliveryPending).toBe(waits)
      expect(b.card().sent).toBeUndefined()
    }
  )

  it('rebuilds the same open ClickUp card from a verified re-read and drops old suggestions', async () => {
    const b = board()
    const fresh = observed()
    await hqExternalAskCard(
      b.deps,
      { ...fresh, sourceAccount: undefined, current: undefined, text: 'Old text' },
      route({ waitingChat: 's1' }),
      new Set()
    )
    const deps = { ...b.deps, scopeOf: async () => room }
    const id = b.items[0].id
    expect(await hqExternalAskCard(deps, fresh, () => null, new Set(), true)).toBe('updated')
    expect(b.items).toHaveLength(1)
    expect(b.items[0].id).toBe(id)
    expect(b.card()).toMatchObject({
      sourceAccount: 'original',
      sourceScope: room.key,
      text: fresh.text
    })
    expect(b.card().route).toBeUndefined()
    expect(b.asked).toHaveLength(1)
    expect(
      await hqExternalAskCard(deps, { ...fresh, sourceAccount: 'other' }, () => null, new Set())
    ).toBe('unverified')
    expect(b.card().sourceAccount).toBe('original')
  })

  it('does not upgrade by login, partial overlap, another task, or after a concurrent close or claim', async () => {
    const b = board()
    const fresh = observed()
    await hqExternalAskCard(
      b.deps,
      { ...fresh, sourceAccount: undefined, current: undefined },
      null,
      new Set()
    )
    const original = b.items[0].refId
    const read = (override: Partial<HqExternalSource> = {}) =>
      hqExternalAskCard(b.deps, { ...fresh, ...override }, () => null, new Set())
    await read({ current: undefined })
    await read({ current: () => false })
    await read({ link: 'https://app.clickup.com/t/other?comment=q' })
    await read({ link: `${fresh.link}&also=r` })
    await read({ at: fresh.at + 1 })
    expect(b.items[0].refId).toBe(original)
    b.deps.scopeOf = async () => {
      b.items[0].done = true
      return room
    }
    await read()
    expect(b.items[0].refId).toBe(original)
    b.items[0].done = false
    b.deps.scopeOf = async () => {
      b.deps.rewrite(
        'i0',
        hqIntakeBellItem({ ...b.card(), sent: { chat: 's1', title: null, at: 100 } })
      )
      return room
    }
    await read()
    expect(b.card().sourceAccount).toBeUndefined()
    expect(b.card().sent?.chat).toBe('s1')
    expect(b.items).toHaveLength(1)
  })

  it('discards an in-flight work decision when the originating ClickUp session expires', async () => {
    let current = true
    const b = board(() => {
      current = false
      return '{"work": 1}'
    })
    b.deps.scopeOf = async () => room
    const item = { ...observed(), current: () => current }
    expect(await hqExternalAskCard(b.deps, item, () => null, new Set())).toBe('unverified')
    expect(b.items).toHaveLength(0)
  })
  it('retries malformed work decisions across readers and exposes persistent failures without dispatch', async () => {
    const db = new PulseDb(':memory:')
    try {
      const results = ['{', '{}', '{"work":9}']
      const b = board(() => results.shift() ?? null)
      const item = source({ parentText: 'Can you export March?' })
      const read = () =>
        hqExternalAskCard({ ...b.deps, noteCheck: db.intake.externalCheck }, item, null, new Set())
      expect(await Promise.all([read(), read()])).toEqual(['check-failed', 'check-failed'])
      expect(await read()).toBe('check-failed')
      expect(b.items).toHaveLength(0)
      expect(await read()).toBe('added')
      expect(await read()).toBe('kept')
      expect(b.items).toHaveLength(1)
      expect(b.card().sent).toBeUndefined()
      expect(b.card().route).toBeUndefined()
      expect(b.card().text).toBe(item.text)
      expect(b.card().summary).toContain('unreadable result')
      expect(b.asked[0]).toContain('Can you export March?')
    } finally {
      db.close()
    }
  })

  it('only remembers explicit negative decisions, and rechecks an edited comment', async () => {
    const results = [null, '{}', '{"work":null}', '{"work":1}']
    const b = board(() => results.shift() ?? null)
    const judged = new Set<string>()
    const read = (text: string) => hqExternalAskCard(b.deps, source({ text }), null, judged)
    expect(await read('Thanks')).toBe('check-failed')
    expect(await read('Thanks')).toBe('check-failed')
    expect(await read('Thanks')).toBe('not-work')
    expect(await read('Thanks')).toBe('kept')
    expect(await read('Thanks. Can you send the totals?')).toBe('added')
  })

  const runtime = (over: { waitingChat?: string; sessionTask?: string } = {}) => ({
    pulseListWaitings: () =>
      over.waitingChat
        ? [
            {
              status: 'open',
              agentSessionId: over.waitingChat,
              sourceRef: 'https://app.clickup.com/t/31632516/DEV-123',
              title: 'Asked Bob about the export'
            }
          ]
        : [],
    pulseListRecentSessions: () =>
      over.sessionTask
        ? [{ sessionId: 's2', closedAt: null, taskRef: over.sessionTask, address: 'app/export' }]
        : [],
    pulseRouter: () => ({ chatName: (chat: string) => `chat ${chat}` }),
    pulseGetSession: () => ({ project: 'app' })
  })
  const route = (over: Parameters<typeof runtime>[0]) =>
    hqTaskChatRoute(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake with only the fields hqTaskChatRoute reads
      runtime(over) as unknown as Parameters<typeof hqTaskChatRoute>[0],
      'https://app.clickup.com/t/31632516/DEV-123',
      ['DEV-123']
    )

  it('keeps multiple active assignments manual instead of starting a third chat', async () => {
    const b = board()
    const current = { ...room, dmHistory: true }
    const fake = {
      ...runtime(),
      pulseRouter: () => ({
        roomTaskWaitings: () => [],
        roomSessions: () =>
          ['one', 'two'].map((sessionId) => ({ sessionId, closedAt: null, taskRef: 'DEV-123' }))
      })
    }
    b.deps.scopeOf = async () => current
    b.deps.triage = async (card) => ({ ...card, sent: { chat: 'third', title: null, at: 5000 } })
    await hqExternalAskCard(
      b.deps,
      observed(),
      (scope) =>
        hqTaskChatRoute(
          fake as unknown as Parameters<typeof hqTaskChatRoute>[0],
          null,
          ['DEV-123'],
          scope
        ),
      new Set()
    )
    expect(b.card().route).toMatchObject({ manual: true, askFirst: true })
    expect(b.card().sent).toBeUndefined()
  })

  it('keeps a ClickUp request visible without asking a model or picking a chat if the room is unknown', async () => {
    const b = board()
    const outcome = await hqExternalAskCard(
      { ...b.deps, scopeOf: async () => null },
      source({ parentText: 'private question' }),
      () => route({ waitingChat: 's1' }),
      new Set()
    )
    expect(outcome).toBe('added')
    expect(b.asked).toHaveLength(0)
    expect(b.card().route).toBeUndefined()
    expect(b.card().text).toBe(source().text)
    expect(JSON.stringify(b.items)).not.toContain('private question')
  })

  it('a ClickUp tag gets a card with the chat that waits on the task as its suggestion', async () => {
    const b = board()
    expect(await hqExternalAskCard(b.deps, source(), route({ waitingChat: 's1' }), new Set())).toBe(
      'added'
    )
    const card = b.card()
    expect(card.sent).toBeUndefined()
    expect(card.route).toMatchObject({ target: 's1', auto: false, model: null })
    expect(b.items[0]!.title).toBe('Where to? Bob')
  })

  it('suggests a live chat that names the task when nothing waits, and none when nothing names it', () => {
    expect(route({ sessionTask: 'DEV-123' })).toMatchObject({ target: 's2', project: 'app' })
    expect(route({})).toBeNull()
  })

  it('DEV-12 never picks the chat or waiting of DEV-123', () => {
    const fake = runtime({ waitingChat: 's1', sessionTask: 'DEV-123' })
    expect(
      hqTaskChatRoute(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake with only the fields hqTaskChatRoute reads
        fake as unknown as Parameters<typeof hqTaskChatRoute>[0],
        'https://app.clickup.com/t/31632516/DEV-12',
        ['DEV-12']
      )
    ).toBeNull()
  })

  it('a letter from a person gets the same card, without a suggestion', async () => {
    const b = board()
    await hqExternalAskCard(
      b.deps,
      source({ link: GMAIL, label: 'Invoice for March', text: 'Please send the invoice' }),
      null,
      new Set()
    )
    expect(b.card()).toMatchObject({ channel: 'gmail', ts: 'letter:letter-1', venue: 'dm' })
    expect(b.card().route).toBeUndefined()
    expect(b.asked[0]).toContain('emails')
  })

  it('never a second card for one source — open or closed — and the model is not asked twice', async () => {
    const b = board()
    const judged = new Set<string>()
    await hqExternalAskCard(b.deps, source(), null, judged)
    b.items[0]!.done = true
    expect(await hqExternalAskCard(b.deps, source(), null, judged)).toBe('kept')
    const thanks = source({ link: `${CLICKUP}1`, text: 'спасибо' })
    await hqExternalAskCard(b.deps, thanks, null, judged)
    await hqExternalAskCard(b.deps, thanks, null, judged)
    expect(b.items).toHaveLength(1)
    expect(b.asked).toHaveLength(2)
  })

  it('a «Where to?» card learns its chat when the item is passed on later', async () => {
    const b = board()
    await hqExternalAskCard(b.deps, source(), null, new Set())
    expect(await hqExternalSentCard(b.deps, source(), 's1', { via: 'forward' })).toBe('updated')
    expect(b.items).toHaveLength(1)
    expect(b.card().sent?.chat).toBe('s1')
  })
})

describe('orca chat send --source', () => {
  const slackBoard = () => {
    const added: PulseBellInput[] = []
    const deps: HqAiCardDeps = {
      openCards: () => [],
      add: (item) => added.push(item),
      rewrite: () => {},
      chatTitle: (chat) => (chat === 'lead' ? 'Lead chat' : null),
      readDraft: async (message) => ({
        ...message,
        threadTs: null,
        author: 'Ann',
        authorSlackId: 'U1',
        venue: 'channel',
        text: 'Please look at the refund',
        links: [],
        files: [],
        permalink: 'https://acme.slack.com/archives/C0123ABCD/p1111111111222222',
        at: 1
      }),
      now: () => 5_000
    }
    return { deps, added }
  }

  it('a ClickUp link gets «✓ went to» with the chat that sent it', async () => {
    const b = board()
    await hqChatSendSourceCard(
      { source: CLICKUP, text: 'Bob asks to fix the export', callerSessionId: 'lead' },
      's1',
      { slack: () => null, external: () => b.deps }
    )
    expect(b.card()).toMatchObject({
      channel: 'clickup',
      aiVia: 'agent',
      forwardedBy: 'Lead chat',
      source: 'DEV-123',
      sent: { chat: 's1' }
    })
  })

  it('a Slack link gets the Slack card, via the agent', async () => {
    const slack = slackBoard()
    expect(
      await raiseHqAgentSourceCard(
        {
          source: 'https://acme.slack.com/archives/C0123ABCD/p1111111111222222',
          text: 'Ann asks about the refund',
          chat: 's1',
          fromSession: 'lead'
        },
        { slack: () => slack.deps, external: () => null }
      )
    ).toBe('added')
    expect(readHqIntake(slack.added[0]!.refId ?? null)).toMatchObject({
      aiVia: 'agent',
      forwardedBy: 'Lead chat',
      sent: { chat: 's1' }
    })
  })

  it('no --source, no card; a link of another site, no card', async () => {
    const b = board()
    const deps = { slack: () => null, external: () => b.deps }
    expect(hqChatSendSourceCard({ text: 'lead to worker' }, 's1', deps)).toBeNull()
    await hqChatSendSourceCard({ source: 'https://example.com/x', text: 'hi' }, 's1', deps)
    expect(b.items).toEqual([])
    expect(b.asked).toEqual([])
  })
})

it('keeps one authoritative receipt when readers and a chat see the same comment concurrently', async () => {
  const b = board()
  await Promise.all([
    hqExternalAskCard(b.deps, source(), null, new Set()),
    hqExternalAskCard(b.deps, source(), null, new Set()),
    hqExternalSentCard(b.deps, source(), 's1', { via: 'forward' })
  ])
  expect(b.items).toHaveLength(1)
  expect(b.card().sent?.chat).toBe('s1')
  b.items[0]!.done = true
  await hqExternalSentCard(b.deps, source(), 's1', { via: 'forward' })
  expect(b.items).toHaveLength(1)
})

it.each([true, false])(
  'keeps one receipt for every part of a nested ClickUp reply, cards first = %s',
  async (cardsFirst) => {
    const b = board()
    const link = 'https://app.clickup.com/t/task?comment='
    const earlier = source({ link: `${link}a` })
    const latest = source({ link: `${link}b` })
    const batch = source({
      link: `${link}q&threadedComment=b&also=a`,
      text: 'First update and correction'
    })
    if (cardsFirst) {
      await hqExternalAskCard(b.deps, earlier, null, new Set())
      await hqExternalAskCard(b.deps, latest, null, new Set())
    }
    await hqExternalSentCard(b.deps, batch, 's1', { via: 'forward' })
    expect(await hqExternalAskCard(b.deps, earlier, null, new Set())).toBe('kept')
    expect(await hqExternalAskCard(b.deps, latest, null, new Set())).toBe('kept')
    expect(b.items.filter((item) => !item.done)).toHaveLength(1)
    expect(b.card()).toMatchObject({
      sent: { chat: 's1' },
      permalink: batch.link,
      text: batch.text
    })
    expect(await hqExternalAskCard(b.deps, source({ link: `${link}q` }), null, new Set())).toBe(
      'added'
    )
  }
)
