/* eslint-disable max-lines -- Why: one suite over the reader; the burst cases share its setup */
import { describe, expect, it, vi } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { SlackApiError } from '../slack/slack-request'
import {
  parseHqReplyPick,
  parseHqReplyRelevance,
  plainSlackText,
  pollHqSlackWaitingReplies,
  type HqSlackWaitingDeps,
  type SlackReadApi,
  type SlackReadMessage
} from './hq-slack-waiting-replies'

const OWNER = 'UOWNER'
const ANNA = 'UANNA'
const ASKED_AT = 1_792_184_200_000
const DAY = 24 * 60 * 60_000

function msg(ts: number, user: string, text: string, extra: Partial<SlackReadMessage> = {}) {
  return { ts: (ts / 1000).toFixed(6), user, text, threadTs: null, bot: false, ...extra }
}

function setup() {
  let now = ASKED_AT
  let id = 0
  const db = new PulseDb(':memory:', { now: () => now, newId: () => `w${++id}` })
  const anna = db.upsertPerson({ name: 'Анна Ли', slackUserId: ANNA })
  const dm: SlackReadMessage[] = []
  const thread: SlackReadMessage[] = []
  const api: SlackReadApi = {
    owner: OWNER,
    history: vi.fn(async (_channel: string, oldest: string) =>
      dm.filter((m) => Number(m.ts) > Number(oldest))
    ),
    replies: vi.fn(async (_channel: string, _threadTs: string, oldest: string) =>
      thread.filter((m) => Number(m.ts) > Number(oldest))
    ),
    dmChannel: vi.fn(async (user: string) => (user === ANNA ? 'DANNA01' : null)),
    userName: vi.fn(async (user: string) => `slack-${user}`),
    permalink: vi.fn(async (channel: string, ts: string) => `https://s.example/${channel}/${ts}`)
  }
  let connected = true
  const deps: HqSlackWaitingDeps = {
    listOpen: () => db.listWaitings({ status: 'open' }),
    personSlackId: (personId) => db.getPerson(personId)?.slackUserId ?? null,
    knownName: (user) => (user === ANNA ? 'Анна Ли' : null),
    read: async (run) => (connected ? run(api) : null),
    recordReply: (waitingId, reply) => db.recordWaitingReply(waitingId, reply),
    isAnswer: async (_question, said) => !said.includes('other topic'),
    now: () => now,
    // Why: the test clock runs before answers kept their parts; the legacy range is tested apart.
    replyPartsSince: 0
  }
  return {
    db,
    anna,
    dm,
    thread,
    api,
    deps,
    at: (ms: number) => {
      now = ms
    },
    disconnect: () => {
      connected = false
    }
  }
}

describe('pollHqSlackWaitingReplies', () => {
  it('keeps an older, unrelated DM thread out of a bound question across polls', async () => {
    const { db, anna, dm, deps, at, api } = setup()
    deps.mechanical = () => true
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Build',
      personId: anna.id,
      source: 'slack',
      sourceRef: 'slack:DANNA01:1792184199.000100'
    })
    const other = '1792183800.000001'
    const reply = msg(ASKED_AT + 10_000, ANNA, 'Billing', { threadTs: other })
    dm.push(
      msg(ASKED_AT - 400_000, OWNER, 'Invoice?', {
        ts: other,
        threadTs: other,
        latestReply: reply.ts
      })
    )
    api.replies = async (_, root) => (root === other ? [reply] : [])
    at(ASKED_AT + 120_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    dm.push(msg(ASKED_AT + 125_000, ANNA, 'Build ready'))
    at(ASKED_AT + 240_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(asked.id)?.reply).toBe('Анна Ли: Build ready')
  })

  it('hears a plain DM answer to a question asked in the DM, once the person pauses', async () => {
    const { db, anna, dm, deps, at } = setup()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'slack',
      sourceRef: 'slack:DANNA01:1792184199.000100',
      agentSessionId: 'chat-1'
    })
    dm.push(msg(ASKED_AT - 60_000, ANNA, 'said before the question'))
    dm.push(msg(ASKED_AT + 60_000, ANNA, 'Sun–Thu'))
    dm.push(msg(ASKED_AT + 90_000, ANNA, '9–18 local time'))
    dm.push(msg(ASKED_AT + 95_000, OWNER, 'thanks'))
    at(ASKED_AT + 120_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    at(ASKED_AT + 160_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(asked.id)).toMatchObject({
      reply: 'Анна Ли: Sun–Thu\nАнна Ли: 9–18 local time',
      replyAuthor: 'Анна Ли',
      replyDeliveredAt: null
    })
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
  })

  it('keeps a later correction visible behind a long reply it takes in the same answer (Codex 16.12 e-ed307520)', async () => {
    const { db, anna, dm, deps, at } = setup()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'slack',
      sourceRef: 'slack:DANNA01:1792184199.000100'
    })
    dm.push(msg(ASKED_AT + 60_000, ANNA, `Sun–Thu ${'x'.repeat(4_500)}`))
    dm.push(msg(ASKED_AT + 90_000, ANNA, 'correction: 10–19'))
    at(ASKED_AT + 160_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    const reply = db.getWaiting(asked.id)?.reply ?? ''
    expect(reply).toContain('Анна Ли: Sun–Thu')
    expect(reply).toContain('Анна Ли: correction: 10–19')
    expect(reply.length).toBeLessThanOrEqual(4_000)
  })

  it('hears the DM for a question recorded with no place, but not for one asked on a task', async () => {
    const { db, anna, dm, deps, at } = setup()
    const byHand = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'manual',
      agentSessionId: 'chat-1'
    })
    const onTask = db.addWaiting({
      direction: 'on-them',
      title: 'Routing review',
      personId: anna.id,
      source: 'clickup',
      sourceRef: 'clickup:DEV-1:123',
      agentSessionId: 'chat-2'
    })
    dm.push(msg(ASKED_AT + 60_000, ANNA, 'Sun–Thu'))
    at(ASKED_AT + 5 * 60_000)
    await pollHqSlackWaitingReplies(deps)
    expect(db.getWaiting(byHand.id)?.reply).toBe('Анна Ли: Sun–Thu')
    expect(db.getWaiting(onTask.id)?.reply).toBeNull()
  })

  it('hears a reply in a DM thread the owner started before recording the question', async () => {
    const { db, anna, dm, thread, deps, at } = setup()
    const byHand = db.addWaiting({
      direction: 'on-them',
      title: 'Shipping facts',
      personId: anna.id,
      source: 'manual',
      agentSessionId: 'chat-1'
    })
    const parentAt = ASKED_AT - 15 * 60_000
    const parentTs = (parentAt / 1000).toFixed(6)
    const replyTs = ((ASKED_AT + 60_000) / 1000).toFixed(6)
    dm.push(msg(parentAt, OWNER, '6 questions', { threadTs: parentTs, latestReply: replyTs }))
    thread.push(msg(parentAt, OWNER, '6 questions', { threadTs: parentTs }))
    thread.push(msg(ASKED_AT - 60_000, ANNA, 'said before the question', { threadTs: parentTs }))
    thread.push(msg(ASKED_AT + 60_000, ANNA, '1. table attached', { threadTs: parentTs }))
    at(ASKED_AT + 5 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(byHand.id)).toMatchObject({
      reply: 'Анна Ли: 1. table attached',
      replyLink: `https://s.example/DANNA01/${replyTs}`
    })
  })

  // Custom build (hq-dm-newer-thread, owner 03.11).
  it('leaves replies in DM threads the owner started after the question to those threads', async () => {
    const { db, anna, dm, deps, at } = setup()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'DEV-1: which copy for the dry run',
      personId: anna.id,
      source: 'slack',
      sourceRef: `slack:DANNA01:${(ASKED_AT / 1000).toFixed(6)}`,
      agentSessionId: 'chat-1'
    })
    const later = ASKED_AT + 4 * DAY
    const first = ((later - 10 * 60_000) / 1000).toFixed(6)
    const second = ((later - 9 * 60_000) / 1000).toFixed(6)
    dm.push(msg(later - 10 * 60_000, OWNER, 'answer after the form?', { threadTs: first }))
    dm.push(msg(later - 9 * 60_000, OWNER, 'and if it solved it at once?', { threadTs: second }))
    dm.push(msg(later - 3 * 60_000, ANNA, 'Hi, agreed', { threadTs: first }))
    dm.push(msg(later - 2 * 60_000, ANNA, 'Leave it for now', { threadTs: second }))
    at(later)

    await pollHqSlackWaitingReplies(deps)

    expect(db.getWaiting(asked.id)?.reply).toBeNull()
  })

  it('takes his newest question in an old thread as what was asked, not the thread opener (04.11)', async () => {
    const { db, anna, thread, api, deps, at } = setup()
    const parentTs = '1792084199.000100'
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'v4 status',
      personId: anna.id,
      source: 'slack',
      sourceRef: `slack:DANNA01:${parentTs}`,
      agentSessionId: 'chat-1'
    })
    vi.mocked(api.replies).mockImplementation(async (_channel, _threadTs, oldest) => [
      msg(ASKED_AT - 100_000_000, OWNER, 'Old question from days ago', {
        ts: parentTs,
        threadTs: parentTs
      }),
      ...thread.filter((m) => Number(m.ts) > Number(oldest))
    ])
    thread.push(msg(ASKED_AT - 5_000, OWNER, 'Is v4 on UAT or prod?', { threadTs: parentTs }))
    thread.push(msg(ASKED_AT + 60_000, ANNA, 'Just shipped, testing now', { threadTs: parentTs }))
    at(ASKED_AT + 5 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(asked.id)).toMatchObject({
      reply: 'Анна Ли: Just shipped, testing now',
      detail: 'Is v4 on UAT or prod?'
    })
  })

  it("keeps the owner's message that opened the thread as what was asked, beside the tags", async () => {
    const { db, anna, thread, api, deps, at } = setup()
    const parentTs = '1792184199.000100'
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      detail: 'Task: DEV-7',
      personId: anna.id,
      source: 'slack',
      sourceRef: `slack:DANNA01:${parentTs}`,
      agentSessionId: 'chat-1'
    })
    // Why: Slack returns a thread's parent first, whatever `oldest` says.
    vi.mocked(api.replies).mockImplementation(async (_channel, _threadTs, oldest) => [
      msg(ASKED_AT - 1_000, OWNER, 'Which <@UANNA> hours do we put on the site?', {
        ts: parentTs,
        threadTs: parentTs
      }),
      ...thread.filter((m) => Number(m.ts) > Number(oldest))
    ])
    thread.push(msg(ASKED_AT + 60_000, ANNA, 'Sun–Thu', { threadTs: parentTs }))
    at(ASKED_AT + 5 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(asked.id)).toMatchObject({
      reply: 'Анна Ли: Sun–Thu',
      detail: expect.stringMatching(/^Which .* hours do we put on the site\?\nTask: DEV-7$/)
    })
  })

  it('still hears the DM when the question’s thread cannot be read', async () => {
    const { db, anna, dm, api, deps, at } = setup()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'slack',
      sourceRef: 'slack:DANNA01:1792184199.000100',
      agentSessionId: 'chat-1'
    })
    vi.mocked(api.replies).mockRejectedValue(new Error('channel_not_found'))
    dm.push(msg(ASKED_AT + 60_000, ANNA, 'Sun–Thu'))
    at(ASKED_AT + 5 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(asked.id)?.reply).toBe('Анна Ли: Sun–Thu')
  })

  it('takes the thread reply but not a newer DM about another topic', async () => {
    const { db, anna, dm, thread, deps, at } = setup()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'slack',
      sourceRef: 'slack:DANNA01:1792184199.000100',
      agentSessionId: 'chat-1'
    })
    thread.push(msg(ASKED_AT + 60_000, ANNA, 'Sun–Thu', { threadTs: '1792184199.000100' }))
    dm.push(msg(ASKED_AT + 90_000, ANNA, 'other topic: lunch?'))
    at(ASKED_AT + 5 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(asked.id)?.reply).toBe('Анна Ли: Sun–Thu')
  })

  it('lets a revoked token or a missing scope reach the reader status', async () => {
    const { db, anna, api, deps, at } = setup()
    db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'manual',
      agentSessionId: 'chat-1'
    })
    vi.mocked(api.history).mockRejectedValue(new SlackApiError('missing_scope', 'missing_scope'))
    at(ASKED_AT + 5 * 60_000)
    await expect(pollHqSlackWaitingReplies(deps)).rejects.toThrow('missing_scope')
  })

  it('takes thread replies from anyone but the owner and bots, never the question itself', async () => {
    const { db, thread, deps, at } = setup()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Search keys',
      source: 'slack',
      sourceRef: 'slack:C0AAAAAAAAA:1792184199.000100'
    })
    const parent = '1792184199.000100'
    thread.push(msg(ASKED_AT + 1_000, 'UCAROL', 'question echo', { ts: parent }))
    thread.push(msg(ASKED_AT + 30_000, OWNER, 'ping', { threadTs: parent }))
    thread.push(msg(ASKED_AT + 40_000, 'UBOT', 'beep', { threadTs: parent, bot: true }))
    thread.push(msg(ASKED_AT + 50_000, 'UCAROL', 'JSON is fine', { threadTs: parent }))
    at(ASKED_AT + 5 * 60_000)
    await pollHqSlackWaitingReplies(deps)
    expect(db.getWaiting(asked.id)).toMatchObject({
      reply: 'slack-UCAROL: JSON is fine',
      replyAuthor: 'slack-UCAROL'
    })
  })

  it('offers only what came after an answer already handled', async () => {
    const { db, anna, dm, deps, at } = setup()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'manual',
      agentSessionId: 'chat-1'
    })
    dm.push(msg(ASKED_AT + 60_000, ANNA, 'Привет'))
    at(ASKED_AT + 5 * 60_000)
    const handled = new Map<string, string>()
    await pollHqSlackWaitingReplies(deps, handled)
    db.markWaitingReplyDelivered(asked.id)
    dm.push(msg(ASKED_AT + 6 * 60_000, ANNA, 'Sun–Thu 9–18'))
    at(ASKED_AT + 10 * 60_000)
    await pollHqSlackWaitingReplies(deps, handled)
    expect(db.getWaiting(asked.id)).toMatchObject({
      reply: 'Анна Ли: Sun–Thu 9–18',
      replyDeliveredAt: null
    })
  })

  it('leaves a week-old question out of the DM watch', async () => {
    const { db, anna, dm, deps, at, api } = setup()
    db.addWaiting({ direction: 'on-them', title: 'Old', personId: anna.id, source: 'manual' })
    dm.push(msg(ASKED_AT + 8 * DAY, ANNA, 'something new'))
    at(ASKED_AT + 8 * DAY + 5 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    expect(api.history).not.toHaveBeenCalled()
  })

  it('does nothing without the owner’s Slack token', async () => {
    const { db, anna, deps, disconnect, api } = setup()
    db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'manual'
    })
    disconnect()
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    expect(api.dmChannel).not.toHaveBeenCalled()
  })
})

describe('pollHqSlackWaitingReplies relevance', () => {
  it('leaves a DM about another topic off the question, and does not ask about it again', async () => {
    const { db, anna, dm, deps, at } = setup()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'manual',
      agentSessionId: 'chat-1'
    })
    dm.push(msg(ASKED_AT + 60_000, ANNA, 'other topic: the signature'))
    at(ASKED_AT + 5 * 60_000)
    const handled = new Map<string, string>()
    await pollHqSlackWaitingReplies(deps, handled)
    expect(db.getWaiting(asked.id)?.reply).toBeNull()
    dm.push(msg(ASKED_AT + 6 * 60_000, ANNA, 'Sun–Thu 9–18'))
    at(ASKED_AT + 10 * 60_000)
    await pollHqSlackWaitingReplies(deps, handled)
    expect(db.getWaiting(asked.id)?.reply).toBe('Анна Ли: Sun–Thu 9–18')
  })
})

describe('plainSlackText', () => {
  it('gives a channel-thread reply to one of the questions asked in that thread, not to each', async () => {
    const { db, thread, deps, at } = setup()
    const parent = '1792184199.000100'
    const ask = (title: string) =>
      db.addWaiting({
        direction: 'on-them',
        title,
        source: 'slack',
        sourceRef: `slack:C0AAAAAAAAA:${parent}`
      })
    const merge = ask('Merge hub !296')
    const move = ask('Repeat the move after the collision')
    const pick = vi.fn(async (questions: readonly string[]) =>
      questions.findIndex((question) => question.includes('Merge'))
    )
    deps.pickAnswer = pick
    thread.push(msg(ASKED_AT + 50_000, 'UCAROL', '@owner merged', { threadTs: parent }))
    at(ASKED_AT + 5 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(pick).toHaveBeenCalledTimes(1)
    expect(db.getWaiting(merge.id)?.reply).toContain('merged')
    expect(db.getWaiting(move.id)?.reply ?? null).toBeNull()
    // Why: the next poll does not offer the same reply to the other question again.
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
  })

  it('gives one DM message to one of the questions asked in separate DM threads, also after a restart', async () => {
    const { db, anna, dm, deps, at } = setup()
    const ask = (title: string, threadTs: string) =>
      db.addWaiting({
        direction: 'on-them',
        title,
        personId: anna.id,
        source: 'slack',
        sourceRef: `slack:DANNA01:${threadTs}`
      })
    at(ASKED_AT - 3_000)
    const connector = ask('Did the hub connector connect', '1792184100.000100')
    at(ASKED_AT - 2_000)
    const cases = ask('Confirm the 18 eval cases', '1792184150.000100')
    at(ASKED_AT - 1_000)
    const amount = ask('Which amount to charge on a card update', '1792184199.000100')
    const pick = vi.fn(async (questions: readonly string[]) => questions.length - 1)
    deps.pickAnswer = pick
    dm.push(msg(ASKED_AT + 60_000, ANNA, 'Привет'))
    dm.push(msg(ASKED_AT + 70_000, ANNA, 'Да'))
    at(ASKED_AT + 160_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(amount.id)?.reply).toContain('Да')
    expect(db.getWaiting(connector.id)?.reply ?? null).toBeNull()
    expect(db.getWaiting(cases.id)?.reply ?? null).toBeNull()
    // Why a fresh map: a restart forgets what this pass handed out; the owner keeps the message.
    expect(await pollHqSlackWaitingReplies(deps, new Map())).toBe(0)
    expect(pick).toHaveBeenCalledTimes(1)
  })

  // Custom build (hq-slack-own-thread, owner 02.11).
  it('gives a reply in a question’s own DM thread to that question, never contested by an older one', async () => {
    const { db, anna, dm, api, deps, at } = setup()
    const ask = (title: string, threadTs: string) =>
      db.addWaiting({
        direction: 'on-them',
        title,
        personId: anna.id,
        source: 'slack',
        sourceRef: `slack:DANNA01:${threadTs}`
      })
    const older = '1792184100.000100'
    const newer = '1792184190.000100'
    at(ASKED_AT - 3_000)
    const first = ask('Which copy for the dry run', older)
    at(ASKED_AT - 1_000)
    const second = ask('Odoo flag and closed subscriptions', newer)
    const reply = msg(ASKED_AT + 60_000, ANNA, 'Closed ones already come', { threadTs: newer })
    dm.push(
      msg(Number(newer) * 1000, OWNER, 'Question', { threadTs: newer, latestReply: reply.ts })
    )
    api.replies = vi.fn(async (_channel: string, threadTs: string, oldest: string) =>
      threadTs === newer && Number(reply.ts) > Number(oldest) ? [reply] : []
    )
    const pick = vi.fn(async () => null)
    deps.pickAnswer = pick
    at(ASKED_AT + 160_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(second.id)?.reply).toContain('Closed ones already come')
    expect(db.getWaiting(first.id)?.reply ?? null).toBeNull()
    expect(pick).not.toHaveBeenCalled()
  })

  it('does not hand a message a question took to another one after the first is closed', async () => {
    const { db, anna, dm, deps, at } = setup()
    const ask = (title: string) =>
      db.addWaiting({ direction: 'on-them', title, personId: anna.id, source: 'manual' })
    at(ASKED_AT - 2_000)
    const review = ask('Approve hub MR !316')
    at(ASKED_AT - 1_000)
    const connector = ask('Did the hub connector connect')
    deps.pickAnswer = vi.fn(async (questions: readonly string[]) =>
      questions.findIndex((question) => question.includes('!316'))
    )
    deps.listTaken = () => db.listWaitings({}).filter((waiting) => waiting.status !== 'open')
    dm.push(msg(ASKED_AT + 60_000, ANNA, 'Looked at !316, all fine, approving'))
    at(ASKED_AT + 160_000)
    await pollHqSlackWaitingReplies(deps)
    expect(db.getWaiting(review.id)?.reply).toContain('!316')
    db.closeWaiting(review.id, 'resolved')
    at(ASKED_AT + 60 * 60_000)
    // Why a fresh map: an hour later, or after a restart, nothing of this pass is remembered.
    expect(await pollHqSlackWaitingReplies(deps, new Map())).toBe(0)
    expect(db.getWaiting(connector.id)?.reply ?? null).toBeNull()
  })

  // 28.10: the owner handled the first card and kept its question open; an hour later an older
  // question took the very same message and raised a second card.
  it('does not hand a message an open question took and the owner handled to another one', async () => {
    const { db, anna, dm, deps, at } = setup()
    const ask = (title: string) =>
      db.addWaiting({ direction: 'on-them', title, personId: anna.id, source: 'manual' })
    at(ASKED_AT - 2_000)
    const older = ask('Customer search flow instead of the not-found letter')
    at(ASKED_AT - 1_000)
    const callback = ask('Callback template + Unassigned')
    deps.pickAnswer = vi.fn(async (questions: readonly string[]) =>
      questions.findIndex((question) => question.includes('Callback'))
    )
    deps.listTaken = () =>
      db
        .listWaitings({})
        .filter((waiting) => (waiting.status === 'open' ? waiting.replyTs !== null : true))
    dm.push(msg(ASKED_AT + 60_000, ANNA, 'If a customer asks to call back, say we will call'))
    at(ASKED_AT + 160_000)
    await pollHqSlackWaitingReplies(deps)
    expect(db.getWaiting(callback.id)?.reply).toContain('call back')
    db.markWaitingReplyDelivered(callback.id)
    at(ASKED_AT + 60 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps, new Map())).toBe(0)
    expect(db.getWaiting(older.id)?.reply ?? null).toBeNull()
  })

  it('gives a DM burst to the one open question it answers, not to every question in that DM', async () => {
    const { db, anna, dm, deps, at } = setup()
    const ask = (title: string) =>
      db.addWaiting({
        direction: 'on-them',
        title,
        personId: anna.id,
        source: 'slack',
        sourceRef: 'slack:DANNA01:1792184199.000100'
      })
    const cases = ask('Confirm the 18 eval cases')
    const refund = ask('Which amount to charge on a card update')
    const connector = ask('Did the hub connector connect')
    const pick = vi.fn(async (questions: readonly string[]) =>
      questions.findIndex((question) => question.includes('connector'))
    )
    deps.pickAnswer = pick
    dm.push(msg(ASKED_AT + 60_000, ANNA, 'Hi'))
    dm.push(msg(ASKED_AT + 70_000, ANNA, 'the connector works too'))
    at(ASKED_AT + 160_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(pick).toHaveBeenCalledTimes(1)
    expect(db.getWaiting(connector.id)?.reply).toContain('the connector works too')
    expect(db.getWaiting(cases.id)?.reply ?? null).toBeNull()
    expect(db.getWaiting(refund.id)?.reply ?? null).toBeNull()
  })

  it('turns Slack link markup into readable text', () => {
    expect(plainSlackText('see <https://x.dev/a|the doc> &amp; <https://x.dev/b>')).toBe(
      'see the doc (https://x.dev/a) & https://x.dev/b'
    )
  })
})

describe('parseHqReplyRelevance', () => {
  it('reads the model’s verdict and counts a garbled one as an answer', () => {
    expect(parseHqReplyRelevance('{"answer": false}')).toBe(false)
    expect(parseHqReplyRelevance('Sure: {"answer": true}')).toBe(true)
    expect(parseHqReplyRelevance('no idea')).toBe(true)
  })
})

describe('parseHqReplyPick', () => {
  it('reads a question number in range, and none for anything else', () => {
    expect(parseHqReplyPick('{"answers": 2}', 3)).toBe(1)
    expect(parseHqReplyPick('{"answers": null}', 3)).toBeNull()
    expect(parseHqReplyPick('{"answers": 4}', 3)).toBeNull()
    expect(parseHqReplyPick('no idea', 3)).toBeNull()
  })
})

describe('pollHqSlackWaitingReplies cadence (pulse-main-stalls)', () => {
  it('reads a day-old question again only after its cadence, and an answer pending at once', async () => {
    const { db, anna, dm, deps, at } = setup()
    db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'slack',
      sourceRef: 'slack:DANNA01:1792184199.000100',
      agentSessionId: 'chat-1'
    })
    const lastRead = new Map<string, number>()
    const poll = () => pollHqSlackWaitingReplies(deps, undefined, undefined, undefined, lastRead)
    at(ASKED_AT + 2 * DAY)
    expect(await poll()).toBe(0)
    // Past its quiet minute, but the question is not due for fifteen minutes.
    dm.push(msg(ASKED_AT + 2 * DAY + 1_000, ANNA, 'Привет'))
    at(ASKED_AT + 2 * DAY + 2 * 60_000)
    expect(await poll()).toBe(0)
    // Due again, but the newest burst is still in its quiet minute: read again on the very next pass,
    // which takes both bursts in one answer.
    dm.push(msg(ASKED_AT + 2 * DAY + 15 * 60_000 + 50_000, ANNA, 'Sun–Thu'))
    at(ASKED_AT + 2 * DAY + 16 * 60_000)
    expect(await poll()).toBe(0)
    at(ASKED_AT + 2 * DAY + 17 * 60_000)
    expect(await poll()).toBe(1)
    at(ASKED_AT + 2 * DAY + 18 * 60_000)
    expect(await poll()).toBe(0)
  })

  it('keeps a burst left for later when the same person then answers elsewhere (Codex 15.12)', async () => {
    const { db, anna, dm, thread, api, deps, at } = setup()
    const parent = '1792184199.000200'
    api.replies = vi.fn(async (channel: string, _threadTs: string, oldest: string) =>
      channel.startsWith('C') ? thread.filter((m) => Number(m.ts) > Number(oldest)) : []
    )
    deps.listTaken = () =>
      db
        .listWaitings({})
        .filter((waiting) => (waiting.status === 'open' ? waiting.replyTs !== null : true))
    const hours = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'slack',
      sourceRef: 'slack:DANNA01:1792184199.000100'
    })
    const price = db.addWaiting({
      direction: 'on-them',
      title: 'Box price',
      personId: anna.id,
      source: 'slack',
      sourceRef: `slack:C0AAAAAAAAA:${parent}`
    })
    const lastRead = new Map<string, number>()
    const poll = () => pollHqSlackWaitingReplies(deps, new Map(), undefined, undefined, lastRead)
    at(ASKED_AT + 2 * DAY)
    await poll()
    dm.push(msg(ASKED_AT + 2 * DAY + 60_000, ANNA, 'Sun–Thu'))
    dm.push(msg(ASKED_AT + 2 * DAY + 5 * 60_000, ANNA, 'and Fri 9–13'))
    thread.push(msg(ASKED_AT + 2 * DAY + 8 * 60_000, ANNA, '$49 a box', { threadTs: parent }))
    for (let minute = 15; minute <= 18; minute += 1) {
      at(ASKED_AT + 2 * DAY + minute * 60_000)
      await poll()
    }
    expect(db.getWaiting(hours.id)?.reply).toContain('Fri 9–13')
    expect(db.getWaiting(price.id)?.reply).toContain('$49')
  })

  it('keeps a burst left for later when a teammate then answers the other question (Codex 15.12)', async () => {
    const { db, anna, dm, thread, api, deps, at } = setup()
    const parent = '1792184199.000200'
    api.replies = vi.fn(async (channel: string, _threadTs: string, oldest: string) =>
      channel.startsWith('C') ? thread.filter((m) => Number(m.ts) > Number(oldest)) : []
    )
    api.userName = vi.fn(async () => 'Bob')
    deps.listTaken = () =>
      db
        .listWaitings({})
        .filter((waiting) => (waiting.status === 'open' ? waiting.replyTs !== null : true))
    const ask = (title: string, sourceRef: string) =>
      db.addWaiting({ direction: 'on-them', title, personId: anna.id, source: 'slack', sourceRef })
    const hours = ask('Phone hours', 'slack:DANNA01:1792184199.000100')
    const days = ask('Working days', 'slack:DANNA01:1792184199.000100')
    const price = ask('Box price', `slack:C0AAAAAAAAA:${parent}`)
    deps.pickAnswer = vi.fn(async (questions: readonly string[], said: string) =>
      questions.findIndex((question) =>
        said.includes('Fri') ? question === 'Working days' : question === 'Phone hours'
      )
    )
    const lastRead = new Map<string, number>()
    const poll = () => pollHqSlackWaitingReplies(deps, new Map(), undefined, undefined, lastRead)
    at(ASKED_AT + 2 * DAY)
    await poll()
    dm.push(msg(ASKED_AT + 2 * DAY + 60_000, ANNA, '9 to 18'))
    dm.push(msg(ASKED_AT + 2 * DAY + 5 * 60_000, ANNA, 'Sun to Fri'))
    thread.push(msg(ASKED_AT + 2 * DAY + 8 * 60_000, 'UBOB', '$49 a box', { threadTs: parent }))
    for (let minute = 15; minute <= 18; minute += 1) {
      at(ASKED_AT + 2 * DAY + minute * 60_000)
      await poll()
    }
    expect(db.getWaiting(price.id)?.reply).toContain('$49')
    expect(db.getWaiting(hours.id)?.reply).toContain('9 to 18')
    expect(db.getWaiting(days.id)?.reply).toContain('Sun to Fri')
  })

  it('still claims an answer recorded before parts by its time range', async () => {
    const { db, anna, dm, deps, at } = setup()
    deps.replyPartsSince = Number.MAX_SAFE_INTEGER
    deps.listTaken = () => db.listWaitings({}).filter((waiting) => waiting.status !== 'open')
    const ask = (title: string) =>
      db.addWaiting({ direction: 'on-them', title, personId: anna.id, source: 'manual' })
    at(ASKED_AT - 2_000)
    const review = ask('Approve hub MR !316')
    at(ASKED_AT - 1_000)
    const connector = ask('Did the hub connector connect')
    db.recordWaitingReply(review.id, {
      text: 'approving',
      author: 'Анна Ли',
      ts: '1792184270.000000'
    })
    db.closeWaiting(review.id, 'resolved')
    // An earlier message of that answer, not kept as a part.
    dm.push(msg(ASKED_AT + 60_000, ANNA, 'Looked at !316, all fine'))
    at(ASKED_AT + 60 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps, new Map())).toBe(0)
    expect(db.getWaiting(connector.id)?.reply ?? null).toBeNull()
  })

  it('does not let a reply in another thread bridge two DM bursts (Codex 15.12)', async () => {
    const { db, anna, dm, thread, api, deps, at } = setup()
    const parent = '1792184199.000200'
    api.replies = vi.fn(async (channel: string, _threadTs: string, oldest: string) =>
      channel.startsWith('C') ? thread.filter((m) => Number(m.ts) > Number(oldest)) : []
    )
    deps.listTaken = () =>
      db
        .listWaitings({})
        .filter((waiting) => (waiting.status === 'open' ? waiting.replyTs !== null : true))
    const ask = (title: string, sourceRef: string) =>
      db.addWaiting({ direction: 'on-them', title, personId: anna.id, source: 'slack', sourceRef })
    const hours = ask('Phone hours', 'slack:DANNA01:1792184199.000100')
    const days = ask('Working days', 'slack:DANNA01:1792184199.000100')
    const price = ask('Box price', `slack:C0AAAAAAAAA:${parent}`)
    deps.pickAnswer = vi.fn(async (questions: readonly string[], said: string) =>
      questions.findIndex((question) =>
        said.includes('Fri') ? question === 'Working days' : question === 'Phone hours'
      )
    )
    const lastRead = new Map<string, number>()
    const poll = () => pollHqSlackWaitingReplies(deps, new Map(), undefined, undefined, lastRead)
    at(ASKED_AT + 2 * DAY)
    await poll()
    dm.push(msg(ASKED_AT + 2 * DAY + 60_000, ANNA, '9 to 18'))
    thread.push(msg(ASKED_AT + 2 * DAY + 110_000, ANNA, '$49 a box', { threadTs: parent }))
    dm.push(msg(ASKED_AT + 2 * DAY + 160_000, ANNA, 'Sun to Fri'))
    for (let minute = 15; minute <= 18; minute += 1) {
      at(ASKED_AT + 2 * DAY + minute * 60_000)
      await poll()
    }
    expect(db.getWaiting(hours.id)?.reply).toContain('9 to 18')
    expect(db.getWaiting(hours.id)?.reply).not.toContain('Sun to Fri')
    expect(db.getWaiting(days.id)?.reply).toContain('Sun to Fri')
    expect(db.getWaiting(price.id)?.reply).toContain('$49')
  })

  it('keeps a thread burst whole when a DM burst ends inside it (Codex r3 15.12)', async () => {
    const { db, anna, dm, thread, api, deps, at } = setup()
    const own = '1792184199.000300'
    api.replies = vi.fn(async (_channel: string, threadTs: string, oldest: string) =>
      threadTs === own ? thread.filter((m) => Number(m.ts) > Number(oldest)) : []
    )
    deps.listTaken = () =>
      db
        .listWaitings({})
        .filter((waiting) => (waiting.status === 'open' ? waiting.replyTs !== null : true))
    const ask = (title: string, sourceRef: string) =>
      db.addWaiting({ direction: 'on-them', title, personId: anna.id, source: 'slack', sourceRef })
    const hours = ask('Phone hours', 'slack:DANNA01:1792184199.000100')
    const price = ask('Box price', `slack:DANNA01:${own}`)
    deps.pickAnswer = vi.fn(async (questions: readonly string[]) =>
      questions.indexOf('Phone hours')
    )
    const lastRead = new Map<string, number>()
    const handled = new Map<string, string>()
    const poll = () => pollHqSlackWaitingReplies(deps, handled, undefined, undefined, lastRead)
    at(ASKED_AT + 2 * DAY)
    await poll()
    dm.push(msg(ASKED_AT + 2 * DAY + 60_000, ANNA, '9 to 18'))
    thread.push(msg(ASKED_AT + 2 * DAY + 80_000, ANNA, '$49 a box', { threadTs: own }))
    dm.push(msg(ASKED_AT + 2 * DAY + 100_000, ANNA, 'Sun to Thu'))
    thread.push(msg(ASKED_AT + 2 * DAY + 130_000, ANNA, 'or $45 a year', { threadTs: own }))
    for (let minute = 15; minute <= 18; minute += 1) {
      at(ASKED_AT + 2 * DAY + minute * 60_000)
      await poll()
    }
    expect(db.getWaiting(hours.id)?.reply).toContain('Sun to Thu')
    expect(db.getWaiting(price.id)?.reply).toContain('$49 a box')
    expect(db.getWaiting(price.id)?.reply).toContain('$45 a year')
  })

  it('reaches a real reply behind an off-topic burst after a delivered answer (Codex 15.12)', async () => {
    const { db, anna, dm, deps, at } = setup()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'slack',
      sourceRef: 'slack:DANNA01:1792184199.000100'
    })
    deps.isAnswer = vi.fn(async (_question: string, said: string) => !said.includes('lunch'))
    const lastRead = new Map<string, number>()
    const handled = new Map<string, string>()
    const poll = () => pollHqSlackWaitingReplies(deps, handled, undefined, undefined, lastRead)
    dm.push(msg(ASKED_AT + 2 * DAY, ANNA, 'Sun–Thu'))
    at(ASKED_AT + 2 * DAY + 2 * 60_000)
    expect(await poll()).toBe(1)
    db.markWaitingReplyDelivered(asked.id)
    dm.push(msg(ASKED_AT + 3 * DAY, ANNA, 'lunch?'))
    dm.push(msg(ASKED_AT + 3 * DAY + 5 * 60_000, ANNA, 'and Fri 9–13'))
    for (let minute = 20; minute <= 23; minute += 1) {
      at(ASKED_AT + 3 * DAY + minute * 60_000)
      await poll()
    }
    expect(db.getWaiting(asked.id)?.reply).toContain('Fri 9–13')
    expect(db.getWaiting(asked.id)?.reply).not.toContain('lunch')
  })

  it('keeps answer bursts minutes apart separate when a slow pass reads both (Codex 15.12)', async () => {
    const { db, anna, dm, deps, at } = setup()
    const ask = (title: string) =>
      db.addWaiting({
        direction: 'on-them',
        title,
        personId: anna.id,
        source: 'slack',
        sourceRef: 'slack:DANNA01:1792184199.000100'
      })
    const hours = ask('Phone hours')
    const price = ask('Box price')
    deps.pickAnswer = vi.fn(async (questions: readonly string[], said: string) =>
      questions.findIndex((question) =>
        said.includes('Sun') ? question.includes('hours') : question.includes('price')
      )
    )
    const lastRead = new Map<string, number>()
    const handled = new Map<string, string>()
    const poll = () => pollHqSlackWaitingReplies(deps, handled, undefined, undefined, lastRead)
    at(ASKED_AT + 2 * DAY)
    expect(await poll()).toBe(0)
    dm.push(msg(ASKED_AT + 2 * DAY + 60_000, ANNA, 'Sun–Thu 9–18'))
    dm.push(msg(ASKED_AT + 2 * DAY + 5 * 60_000, ANNA, '$49 a box'))
    at(ASKED_AT + 2 * DAY + 15 * 60_000)
    expect(await poll()).toBe(2)
    at(ASKED_AT + 2 * DAY + 16 * 60_000)
    expect(await poll()).toBe(0)
    expect(db.getWaiting(hours.id)?.reply).toContain('Sun–Thu')
    expect(db.getWaiting(hours.id)?.reply).not.toContain('$49')
    expect(db.getWaiting(price.id)?.reply).toContain('$49')
  })

  it('takes every DM burst of a slow read when a newer reply comes in the own thread (Codex r4 15.12)', async () => {
    const { db, anna, dm, thread, api, deps, at } = setup()
    const own = '1792184199.000300'
    api.replies = vi.fn(async (_channel: string, threadTs: string, oldest: string) =>
      threadTs === own ? thread.filter((m) => Number(m.ts) > Number(oldest)) : []
    )
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'slack',
      sourceRef: `slack:DANNA01:${own}`
    })
    const lastRead = new Map<string, number>()
    const handled = new Map<string, string>()
    const poll = () => pollHqSlackWaitingReplies(deps, handled, undefined, undefined, lastRead)
    at(ASKED_AT + 2 * DAY)
    await poll()
    dm.push(msg(ASKED_AT + 2 * DAY + 60_000, ANNA, '9 to 18'))
    dm.push(msg(ASKED_AT + 2 * DAY + 5 * 60_000, ANNA, 'Sun to Thu'))
    thread.push(msg(ASKED_AT + 2 * DAY + 8 * 60_000, ANNA, 'Fri 9 to 13', { threadTs: own }))
    for (let minute = 15; minute <= 18; minute += 1) {
      at(ASKED_AT + 2 * DAY + minute * 60_000)
      await poll()
      db.markWaitingReplyDelivered(asked.id)
    }
    const reply = db.getWaiting(asked.id)?.reply
    expect(reply).toContain('9 to 18')
    expect(reply).toContain('Sun to Thu')
    expect(reply).toContain('Fri 9 to 13')
  })

  it('judges a DM answer and a reply in an older DM thread apart (Codex r4 15.12)', async () => {
    const { db, anna, dm, thread, deps, at } = setup()
    const parent = ((ASKED_AT - 60_000) / 1000).toFixed(6)
    const ask = (title: string) =>
      db.addWaiting({ direction: 'on-them', title, personId: anna.id, source: 'manual' })
    const hours = ask('Phone hours')
    const price = ask('Box price')
    deps.pickAnswer = vi.fn(async (questions: readonly string[], said: string) =>
      questions.indexOf(said.includes('$49') ? 'Box price' : 'Phone hours')
    )
    const reply = msg(ASKED_AT + 60_000 + 20_000, ANNA, '$49 a box', { threadTs: parent })
    dm.push(
      msg(ASKED_AT - 60_000, OWNER, 'Prices?', { threadTs: parent, latestReply: reply.ts }),
      msg(ASKED_AT + 60_000, ANNA, '9 to 18')
    )
    thread.push(reply)
    at(ASKED_AT + 5 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps, new Map())).toBe(2)
    expect(db.getWaiting(hours.id)?.reply).toContain('9 to 18')
    expect(db.getWaiting(hours.id)?.reply).not.toContain('$49')
    expect(db.getWaiting(price.id)?.reply).toContain('$49')
  })

  it('reads again at once a follow-up still in its quiet minute, also for a question that has an answer', async () => {
    const { db, anna, dm, deps, at } = setup()
    const asked = db.addWaiting({
      direction: 'on-them',
      title: 'Phone hours',
      personId: anna.id,
      source: 'manual',
      agentSessionId: 'chat-1'
    })
    const lastRead = new Map<string, number>()
    const poll = () => pollHqSlackWaitingReplies(deps, undefined, undefined, undefined, lastRead)
    const HOUR = 60 * 60_000
    dm.push(msg(ASKED_AT + 80 * 60_000, ANNA, 'Привет'))
    at(ASKED_AT + 90 * 60_000)
    expect(await poll()).toBe(1)
    db.markWaitingReplyDelivered(asked.id)
    dm.push(msg(ASKED_AT + 3 * HOUR - 30_000, ANNA, 'Sun–Thu 9–18'))
    at(ASKED_AT + 3 * HOUR)
    expect(await poll()).toBe(0)
    at(ASKED_AT + 3 * HOUR + 60_000)
    expect(await poll()).toBe(1)
  })
})

describe('Slack replies several questions in one thread see (Codex 16.12)', () => {
  const parent = '1792184199.000100'
  const askIn = (db: PulseDb, title: string) =>
    db.addWaiting({
      direction: 'on-them',
      title,
      source: 'slack',
      sourceRef: `slack:C0AAAAAAAAA:${parent}`
    })

  it('gives each question the reply only it sees, when both land within a minute', async () => {
    const { db, thread, deps, at } = setup()
    deps.mechanical = () => true
    const first = askIn(db, 'Which build')
    thread.push(msg(ASKED_AT + 10_000, 'UCAROL', 'build 312', { threadTs: parent }))
    thread.push(msg(ASKED_AT + 20_000, OWNER, 'And which branch?', { threadTs: parent }))
    at(ASKED_AT + 21_000)
    const second = askIn(db, 'Which branch')
    thread.push(msg(ASKED_AT + 30_000, 'UCAROL', 'branch custom', { threadTs: parent }))
    at(ASKED_AT + 5 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(2)
    expect(db.getWaiting(first.id)?.reply).toContain('build 312')
    expect(db.getWaiting(first.id)?.reply).not.toContain('branch custom')
    expect(db.getWaiting(second.id)?.reply).toContain('branch custom')
    expect(db.getWaiting(second.id)?.reply).not.toContain('build 312')
  })

  it('keeps the claim on an answer after the same question took a follow-up, also after a restart', async () => {
    const { db, thread, deps, at } = setup()
    deps.mechanical = () => true
    deps.listTaken = () =>
      db
        .listWaitings({})
        .filter((waiting) => (waiting.status === 'open' ? waiting.replyTs !== null : true))
    const older = askIn(db, 'Which build')
    at(ASKED_AT + 1_000)
    const newer = askIn(db, 'Is the build out')
    thread.push(msg(ASKED_AT + 60_000, 'UCAROL', 'out since noon', { threadTs: parent }))
    at(ASKED_AT + 3 * 60_000)
    const handled = new Map<string, string>()
    expect(await pollHqSlackWaitingReplies(deps, handled)).toBe(1)
    expect(db.getWaiting(newer.id)?.reply).toContain('out since noon')
    db.markWaitingReplyDelivered(newer.id)
    thread.push(msg(ASKED_AT + 10 * 60_000, 'UCAROL', 'and synced', { threadTs: parent }))
    at(ASKED_AT + 12 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps, handled)).toBe(1)
    expect(db.getWaiting(newer.id)?.reply).toContain('and synced')
    db.markWaitingReplyDelivered(newer.id)
    at(ASKED_AT + 20 * 60_000)
    // Why a fresh map: a restart forgets what the passes handed out; the claims stay in the record.
    expect(await pollHqSlackWaitingReplies(deps, new Map())).toBe(0)
    expect(db.getWaiting(older.id)?.reply ?? null).toBeNull()
  })
})
it.each([true, false])(
  'a cumulative Slack read retains only new fragments after manual review (skip=%s)',
  async (skip) => {
    const { db, deps, thread, at, api } = setup()
    const { bindIncomingHold, waitingKeys } = await import('./hq-incoming-hold')
    const { hqWaitingReplyBellItems } = await import('../../shared/hq-waiting-reply-bell')
    const { withIncomingOrigin, originKey } = await import('./hq-incoming-origin')
    const root = '1792184199.000100'
    api.permalink = async (channel, ts) =>
      `https://example.slack.com/archives/${channel}/p${ts.replace('.', '')}?thread_ts=${root}`
    deps.read = async (run) => run(withIncomingOrigin(api, { sourceAccount: 'test-account' }))
    bindIncomingHold({ active: () => true, held: db.intake.reviews.held })
    try {
      const w = db.addWaiting({
        direction: 'on-them',
        title: 'Deployment',
        source: 'slack',
        sourceRef: `slack:CEXAMPLE:${root}`
      })
      const first = msg(ASKED_AT + 1000, ANNA, 'One', { threadTs: root })
      const second = msg(ASKED_AT + 110000, ANNA, 'Two\ncontinued', { threadTs: root })
      const third = msg(ASKED_AT + 115000, ANNA, 'Three', { threadTs: root })
      thread.push(msg(ASKED_AT - 1000, OWNER, 'Deployment?', { ts: root, threadTs: root }), first)
      at(ASKED_AT + 80000)
      await pollHqSlackWaitingReplies(deps)
      const pending = db.getWaiting(w.id)!
      const item = db.addInboxItem(hqWaitingReplyBellItems([pending], () => null)[0]).record
      thread.push(second, third)
      at(ASKED_AT + 200000)
      await pollHqSlackWaitingReplies(deps)
      const held = db.getWaiting(w.id)?.replyNext
      expect(held?.parts).toEqual([second.ts, third.ts])
      expect(held?.text).not.toContain('One')
      expect(held?.text).toContain('Two')
      const reviews = db.intake.reviews
      expect(reviews.origin(originKey(`waiting:${w.id}`, third.ts))).toMatchObject({
        sourceQuestionTs: root
      })
      expect(
        reviews.claim(
          {
            operation: 'op',
            keys: waitingKeys(pending),
            item,
            provider: 'slack',
            changes: 0,
            session: 'chat'
          },
          skip
        )
      ).toBe(true)
      if (!skip) {
        expect(reviews.begin('op', item.id, 'chat')).toBe(true)
        expect(reviews.settle('op', item.id, 'accepted', 'chat')).toBe('accepted')
      }
      const next = db.getWaiting(w.id)!
      expect(next.replyTs).toBe(third.ts)
      expect(next.replyParts).toEqual([second.ts, third.ts])
      expect(reviews.prior(waitingKeys(next))).toBeNull()
    } finally {
      bindIncomingHold(undefined)
      db.close()
    }
  }
)
