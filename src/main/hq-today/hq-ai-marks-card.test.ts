import { describe, expect, it, vi } from 'vitest'
import type { PulseBellInput } from '../../shared/pulse-bell'
import { hqIntakeBellItem, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import type { SlackOwnerResult } from '../slack/slack-owner-actions'
import { hqAiTakenCard, hqKeepLiveAiCards, type HqAiCardDeps } from './hq-ai-marks-card'
import { createHqAiMarks, type HqAiMarkRow, type HqAiMarksStore } from './hq-ai-marks'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const draft: HqIntakeDraft = {
  channel: 'C1',
  ts: '111.1',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U1',
  venue: 'channel',
  text: 'Can you check the report?',
  links: [],
  files: [],
  permalink: 'https://acme.slack.com/archives/C1/p1111',
  at: 111_100
}

function board(open: HqIntake[] = []) {
  const items = open.map((card, index) => ({ id: `i${index}`, ...hqIntakeBellItem(card) }))
  const added: PulseBellInput[] = []
  const rewritten: { id: string; item: PulseBellInput }[] = []
  const readDraft = vi.fn(async () => draft)
  const deps: HqAiCardDeps = {
    openCards: () => items.map((item) => ({ id: item.id, refId: item.refId ?? null })),
    add: (item) => {
      added.push(item)
      items.push({ id: `i${items.length}`, ...item })
    },
    rewrite: (id, item) => rewritten.push({ id, item }),
    chatTitle: (chat) => (chat === 's1' ? 'Report chat' : null),
    readDraft,
    now: () => 5_000
  }
  return { deps, added, rewritten, readDraft }
}

function memoryStore(): HqAiMarksStore {
  const rows: HqAiMarkRow[] = []
  return {
    aiTaken: (input) => {
      if (rows.some((row) => row.channel === input.channel && row.ts === input.ts)) {
        return false
      }
      rows.push({ ...input, liveChat: input.chat, doneAt: null })
      return true
    },
    aiReleased: () => {},
    aiMarkOf: () => null,
    aiMarksToFinish: () => [],
    aiFinished: () => {},
    sentMessage: () => null,
    liveChat: (id) => id
  }
}

/** The marks service wired to a real card board, the way hq-ai-marks-deps does it. */
function wired() {
  const b = board()
  const cards: Promise<unknown>[] = []
  const store = memoryStore()
  const service = createHqAiMarks({
    store: () => store,
    takenName: () => 'robot_face',
    react: async (): Promise<SlackOwnerResult> => 'done',
    ack: async (): Promise<SlackOwnerResult> => 'done',
    now: () => 1_000,
    warn: () => {},
    card: (input) => void cards.push(hqAiTakenCard(b.deps, input))
  })
  return { ...b, service, settle: () => Promise.all(cards) }
}

describe('hq-ai-marks card: a message a chat took by itself shows in the router', () => {
  it('answer → one card naming the chat, with the passed words and no Slack read', async () => {
    const w = wired()
    w.service.take([{ channel: 'C1', ts: '111.1' }], 's1', 'answer', draft)
    await w.settle()
    expect(w.added).toHaveLength(1)
    const card = readHqIntake(w.added[0].refId ?? null)
    expect(card?.sent).toEqual({ chat: 's1', title: 'Report chat', at: 5_000 })
    expect(card?.aiVia).toBe('answer')
    expect(card?.text).toBe(draft.text)
    expect(card?.author).toBe('Ann')
    expect(card?.permalink).toBe(draft.permalink)
    expect(w.readDraft).not.toHaveBeenCalled()
  })

  it('reply → a card, its words read from Slack', async () => {
    const w = wired()
    w.service.take([{ channel: 'C1', ts: '111.1' }], 's2', 'reply')
    await w.settle()
    expect(w.readDraft).toHaveBeenCalledTimes(1)
    const card = readHqIntake(w.added[0].refId ?? null)
    expect(card?.sent?.chat).toBe('s2')
    expect(card?.sent?.title).toBeNull()
    expect(card?.aiVia).toBe('reply')
  })

  it('the same message taken again → no second card', async () => {
    const w = wired()
    w.service.take([{ channel: 'C1', ts: '111.1' }], 's1', 'reply')
    w.service.take([{ channel: 'C1', ts: '111.1' }], 's1', 'reply')
    w.service.take([{ channel: 'C1', ts: '111.1' }], 's1', 'answer', draft)
    await w.settle()
    expect(w.added).toHaveLength(1)
  })

  it('router and owner takes raise no card here — they have their own', async () => {
    const w = wired()
    w.service.take([{ channel: 'C1', ts: '111.1' }], 's1', 'router')
    w.service.take([{ channel: 'C1', ts: '222.2' }], 's1', 'owner')
    await w.settle()
    expect(w.added).toHaveLength(0)
  })

  it('a card already open for the message (👾) learns the chat — no second card', async () => {
    const open: HqIntake = { ...draft, repoId: null, project: null, summary: 'check' }
    const b = board([open])
    const outcome = await hqAiTakenCard(b.deps, {
      messages: [{ channel: 'C1', ts: '111.1' }],
      chat: 's1',
      via: 'reply'
    })
    expect(outcome).toBe('updated')
    expect(b.added).toHaveLength(0)
    expect(b.rewritten).toHaveLength(1)
    const card = readHqIntake(b.rewritten[0].item.refId ?? null)
    expect(card?.sent?.chat).toBe('s1')
    expect(card?.aiVia).toBe('reply')
  })

  it('a series card the chat got whole learns the chat; one it got part of keeps its Send', async () => {
    const open: HqIntake = {
      ...draft,
      ts: '100.0',
      more: ['111.1'],
      repoId: null,
      project: null,
      summary: 'check'
    }
    const whole = board([open])
    expect(
      await hqAiTakenCard(whole.deps, {
        messages: [
          { channel: 'C1', ts: '100.0' },
          { channel: 'C1', ts: '111.1' }
        ],
        chat: 's1',
        via: 'answer'
      })
    ).toBe('updated')
    expect(whole.added).toHaveLength(0)
    // Codex 10.12: the chat never got 100.0 — the card is not «sent», and no second card is raised.
    const part = board([open])
    expect(
      await hqAiTakenCard(part.deps, {
        messages: [{ channel: 'C1', ts: '111.1' }],
        chat: 's1',
        via: 'answer'
      })
    ).toBe('kept')
    expect(part.rewritten).toHaveLength(0)
    expect(part.added).toHaveLength(0)
  })

  it('a poll keeps a card a take raised or rewrote after its snapshot', () => {
    const sentCard: HqIntake = {
      ...draft,
      repoId: null,
      project: null,
      summary: 'check',
      sent: { chat: 's1', title: 'Report chat', at: 5_000 },
      aiVia: 'answer'
    }
    const plain: HqIntake = { ...sentCard, sent: undefined, aiVia: undefined }
    const payload = (card: HqIntake) => hqIntakeBellItem(card).refId ?? null
    const cards = new Map<string, HqIntake>([['k-old', plain]])
    const snapshot = new Map([['k-old', payload(plain)]])
    const live = new Map([
      ['k-old', payload({ ...sentCard })],
      ['k-new', payload({ ...sentCard, ts: '222.2' })],
      ['k-done', payload({ ...sentCard, ts: '333.3' })]
    ])
    hqKeepLiveAiCards(cards, snapshot, live, new Set(['k-done']))
    expect(cards.get('k-old')?.sent?.chat).toBe('s1')
    expect(cards.get('k-new')?.ts).toBe('222.2')
    expect(cards.has('k-done')).toBe(false)
  })

  it('an open card some chat already has stays as it is', async () => {
    const open: HqIntake = {
      ...draft,
      repoId: null,
      project: null,
      summary: 'check',
      sent: { chat: 's9', title: 'Other', at: 1 }
    }
    const b = board([open])
    expect(
      await hqAiTakenCard(b.deps, {
        messages: [{ channel: 'C1', ts: '111.1' }],
        chat: 's1',
        via: 'reply'
      })
    ).toBe('kept')
    expect(b.added).toHaveLength(0)
    expect(b.rewritten).toHaveLength(0)
  })

  it('an unreadable message raises no card', async () => {
    const b = board()
    b.deps.readDraft = async () => null
    expect(
      await hqAiTakenCard(b.deps, {
        messages: [{ channel: 'C1', ts: '111.1' }],
        chat: 's1',
        via: 'reply'
      })
    ).toBe('unread')
    expect(b.added).toHaveLength(0)
  })
})
