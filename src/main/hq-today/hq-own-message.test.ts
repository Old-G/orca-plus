// Router T1b (owner 23.12, «роутер ловит наши же сообщения»): what we wrote is no incoming request, in every
// source; a person's words, an unknown author and the owner's own mark keep their card.
import { describe, expect, it } from 'vitest'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { hqIntakeBellItem, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { raiseHqAgentSourceCard } from './hq-agent-source-card'
import { hqAiTakenCard, hqCloseFinishedCards, type HqAiCardDeps } from './hq-ai-marks-card'
import { createHqAiMarks, type HqAiMarkRow, type HqAiMarksStore } from './hq-ai-marks'
import { hqExternalAskCard, hqExternalSentCard } from './hq-external-card'
import type { HqExternalCardDeps, HqExternalSource } from './hq-external-card-types'
import { hqOwnMessage, type HqOwnMessage } from './hq-own-message'

const OWNER = 'U0OWNER'
const ACCOUNTS: Record<string, string[]> = {
  slack: [OWNER.toLowerCase()],
  clickup: ['100', '200'],
  gitlab: ['acme-bot'],
  gmail: []
}
const DEV = 'https://app.clickup.com/t/90000001/DEV-1'
const MR = 'https://gitlab.com/acme/app/-/merge_requests/12'

const nowhere = { link: null, title: 'x', project: null, sessionId: 's1', text: 'Which version?' }
const noCall = { call: { sessionId: null, toolUseId: null } }

/** Pulse with one message of ours in each source, and a card board over it. */
function world() {
  const db = new PulseDb(':memory:')
  const at = Date.now()
  db.recordAgentSend({ ...nowhere, ...noCall, key: 'slack:C1:111.1', ts: '111.1', at })
  db.recordAgentSend({ ...nowhere, ...noCall, key: 'clickup:DEV-1', ts: 'comment:900', at })
  db.recordAgentSend({ ...nowhere, ...noCall, key: 'gitlab:acme/app!12', ts: 'note:77', at })
  const own: HqOwnMessage = hqOwnMessage({
    sent: (channel, ts) => db.router.aiIsOwnSend(channel, ts),
    marked: (channel, ts) => db.router.aiOwnerMarked(channel, ts),
    accounts: async (service) => new Set(ACCOUNTS[service])
  })
  const items: (PulseBellInput & { id: string })[] = []
  const rewrite = (id: string, item: PulseBellInput): void => {
    items[items.findIndex((entry) => entry.id === id)] = { ...item, id }
  }
  const add = (item: PulseBellInput): void => void items.push({ ...item, id: `i${items.length}` })
  const open = () =>
    items.map((item) => ({
      id: item.id,
      refId: item.refId ?? null,
      dedupeKey: item.dedupeKey ?? null
    }))
  const slack = (authorSlackId: string | null, ts = '111.1'): HqAiCardDeps => ({
    openCards: open,
    add,
    rewrite,
    chatTitle: () => 'Report chat',
    readDraft: async () => ({
      channel: 'C1',
      ts,
      threadTs: null,
      author: 'Ann',
      authorSlackId,
      venue: 'channel',
      text: 'Can you check the report?',
      links: [],
      files: [],
      permalink: null,
      at
    }),
    own,
    now: () => at
  })
  const external: HqExternalCardDeps = {
    cards: open,
    add,
    rewrite,
    chatTitle: () => 'Report chat',
    ask: async () => '{"work": 1}',
    noteCheck: () => 1,
    own,
    now: () => at
  }
  const card = (): HqIntake | null => readHqIntake(items[0]?.refId ?? null)
  return { db, own, items, slack, external, card }
}

const source = (over: Partial<HqExternalSource>): HqExternalSource => ({
  link: `${DEV}?comment=901`,
  author: 'Bob',
  text: 'The export breaks on empty rows, please fix',
  label: null,
  at: 1_000,
  ...over
})

const taken = (ts = '111.1') =>
  ({ messages: [{ channel: 'C1', ts }], chat: 's1', via: 'agent' }) as const

describe('our own message is no incoming request', () => {
  it('a message written by the owner or our agents raises no card from any source', async () => {
    const w = world()
    // In the send log: an agent wrote it, whoever the source names as its author.
    expect(await hqAiTakenCard(w.slack(null), taken())).toBe('own')
    for (const link of [`${DEV}?comment=900`, `${MR}#note_77`]) {
      expect(await hqExternalAskCard(w.external, source({ link }), null, new Set())).toBe('own')
      expect(await hqExternalSentCard(w.external, source({ link }), 's1', { via: 'forward' })).toBe(
        'own'
      )
      const agent = { source: link, text: 'BLOCKED', chat: 's1', fromSession: null }
      const deps = { slack: () => null, external: () => w.external }
      expect(await raiseHqAgentSourceCard(agent, deps)).toBe('own')
    }
    // By the author's account: typed by hand, or a service account of ours.
    expect(await hqAiTakenCard(w.slack(OWNER, '222.2'), taken('222.2'))).toBe('own')
    const byAccount = [
      source({ authorId: '100' }),
      source({ authorId: '200' }),
      source({ link: `${MR}#note_78`, authorId: 'Acme-Bot' })
    ]
    for (const said of byAccount) {
      expect(await hqExternalAskCard(w.external, said, null, new Set())).toBe('own')
      expect(await hqExternalSentCard(w.external, said, 's1', { via: 'forward' })).toBe('own')
    }
    // --source on a whole task or MR names no message: the words are the agent's own.
    for (const link of [DEV, MR]) {
      const agent = { source: link, text: 'BLOCKED', chat: 's1', fromSession: null }
      const deps = { slack: () => null, external: () => w.external }
      expect(await raiseHqAgentSourceCard(agent, deps)).toBe('own')
    }
    expect(w.items).toEqual([])
  })

  it('a bot relaying another person request keeps its card', async () => {
    const w = world()
    expect(await hqAiTakenCard(w.slack('U0FORMBOT', '333.3'), taken('333.3'))).toBe('added')
    const relayed = source({ author: 'Form bot', authorId: '300' })
    expect(await hqExternalAskCard(w.external, relayed, null, new Set())).toBe('added')
    expect(w.items).toHaveLength(2)
  })

  it('an author nobody read keeps the card, also when the accounts cannot be read', async () => {
    const w = world()
    expect(await hqAiTakenCard(w.slack(null, '333.3'), taken('333.3'))).toBe('added')
    expect(await hqExternalAskCard(w.external, source({}), null, new Set())).toBe('added')
    const blind = hqOwnMessage({
      sent: () => false,
      marked: () => false,
      accounts: async () => {
        throw new Error('no config')
      }
    })
    expect(await blind({ channel: 'clickup', ts: ['comment:1'], authorId: '100' })).toBe(false)
  })

  it('an owner mark on our own message still routes it', async () => {
    const w = world()
    w.db.router.markSeen('hq-intake:C1:111.1', Date.now(), 'intake', null)
    expect(await hqAiTakenCard(w.slack(OWNER), taken())).toBe('added')
    expect(w.card()?.sent?.chat).toBe('s1')
  })

  it('an answer without its own link is not taken for our question it points to', async () => {
    const w = world()
    const answer = source({ link: `${DEV}?comment=900`, authorId: '300', linkIsQuestion: true })
    expect(await hqExternalSentCard(w.external, answer, 's1', { via: 'forward' })).toBe('added')
  })

  it('a batch of comments is ours only when every one is', async () => {
    const w = world()
    const said = { channel: 'clickup', authorId: null }
    expect(await w.own({ ...said, ts: ['comment:900'] })).toBe(true)
    expect(await w.own({ ...said, ts: ['comment:900', 'comment:901'] })).toBe(false)
    // A longer id that only ends the same is another message.
    expect(await w.own({ ...said, ts: ['comment:00'] })).toBe(false)
  })
})

describe('the card of a finished message', () => {
  const base: HqIntake = {
    channel: 'C1',
    ts: '111.1',
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'U1',
    venue: 'channel',
    text: 'Can you check the report?',
    links: [],
    files: [],
    permalink: null,
    at: 1,
    repoId: null,
    project: null,
    summary: 'Check the report'
  }
  const sent = { chat: 's1', title: 'Report chat', at: 1 }

  function closed(
    card: Partial<HqIntake>,
    over: { done?: readonly string[]; marked?: boolean } = {}
  ): string[] {
    const out: string[] = []
    const item = hqIntakeBellItem({ ...base, ...card })
    hqCloseFinishedCards(
      {
        openCards: () => [{ id: 'i0', refId: item.refId ?? null }],
        close: (id) => out.push(id),
        done: (_channel, ts) => (over.done ?? ['111.1']).includes(ts),
        marked: () => over.marked ?? false
      },
      { channel: 'C1', ts: '111.1', chat: 's1', liveChat: 's1' }
    )
    return out
  }

  it('a card already open for the thread closes when the chat finished and the message is done', () => {
    expect(closed({})).toEqual(['i0'])
    expect(closed({ sent, aiVia: 'reply' })).toEqual(['i0'])
    expect(closed({ sent, aiVia: 'forward' })).toEqual(['i0'])
  })

  it('stays while something in it is not finished, or it is not this chat’s to close', () => {
    expect(closed({}, { done: [] })).toEqual([])
    expect(closed({ more: ['112.1'] }, { done: ['111.1'] })).toEqual([])
    expect(closed({ ts: '999.9' }, { done: ['111.1', '999.9'] })).toEqual([])
    expect(closed({ sent: { ...sent, chat: 's2' }, aiVia: 'reply' })).toEqual([])
    expect(closed({ sent })).toEqual([])
    expect(closed({}, { marked: true })).toEqual([])
    expect(closed({ sent, aiVia: 'reply' }, { marked: true })).toEqual([])
    const thread = { conversationId: 'c1', lastTs: '113.1' }
    expect(closed(thread, { done: ['111.1', '113.1'] })).toEqual([])
  })

  it('only a ✅ on the message counts as finished, not a refused or missing one', async () => {
    const row = (ts: string): HqAiMarkRow => ({
      channel: 'C1',
      ts,
      chat: 's1',
      liveChat: 's1',
      via: 'reply',
      at: 1,
      doneAt: null
    })
    const store: HqAiMarksStore = {
      aiTaken: () => true,
      aiReleased: () => {},
      aiMarkOf: () => null,
      aiMarksToFinish: () => [row('1.1'), row('2.2'), row('3.3')],
      aiFinished: () => {},
      sentMessage: () => null,
      liveChat: (id) => id
    }
    const seen: [string, boolean, boolean][] = []
    const service = createHqAiMarks({
      store: () => store,
      takenName: () => null,
      react: async () => 'done',
      ack: async (_channel, ts) => (ts === '1.1' ? 'gone' : ts === '2.2' ? 'done' : 'already'),
      now: () => 1,
      closeCards: (mark, thanked) =>
        seen.push([mark.ts, thanked('C1', '1.1'), thanked('C1', '2.2')])
    })
    await service.finish(0)
    expect(seen).toEqual([
      ['2.2', false, true],
      ['3.3', false, true]
    ])
  })
})
