import { describe, expect, it, vi } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import {
  hqWaitingAgreeReactions,
  parseSlackMessageRef,
  HQ_WAITING_AGREE_REACTIONS
} from '../../shared/hq-waiting-replies'
import {
  pollHqSlackWaitingReplies,
  type HqSlackWaitingDeps,
  type SlackReadApi,
  type SlackReadMessage
} from './hq-slack-waiting-replies'
import type { SlackReactedMessage } from './hq-slack-waiting-reactions'

const OWNER = 'UOWNER'
const ANNA = 'UANNA'
const BOB = 'UBOB'
const ASKED_AT = 1_792_184_200_000
const QUESTION_TS = '1792184199.000100'

function setup(agree: readonly string[] = HQ_WAITING_AGREE_REACTIONS) {
  let now = ASKED_AT
  let id = 0
  const db = new PulseDb(':memory:', { now: () => now, newId: () => `w${++id}` })
  const anna = db.upsertPerson({ name: 'Ann Lee', slackUserId: ANNA })
  const dm: SlackReadMessage[] = []
  const onQuestion: SlackReactedMessage = {
    user: OWNER,
    text: 'Can we ship on Sunday?',
    reactions: []
  }
  const api: SlackReadApi = {
    owner: OWNER,
    history: vi.fn(async (_channel: string, oldest: string) =>
      dm.filter((m) => Number(m.ts) > Number(oldest))
    ),
    replies: vi.fn(async () => []),
    dmChannel: vi.fn(async (user: string) => (user === ANNA ? 'DANNA01' : null)),
    userName: vi.fn(async (user: string) => `slack-${user}`),
    permalink: vi.fn(async (channel: string, ts: string) => `https://s.example/${channel}/${ts}`),
    reactions: vi.fn(async () => onQuestion)
  }
  const deps: HqSlackWaitingDeps = {
    listOpen: () => db.listWaitings({ status: 'open' }),
    personSlackId: (personId) => db.getPerson(personId)?.slackUserId ?? null,
    knownName: (user) => (user === ANNA ? 'Ann Lee' : null),
    read: async (run) => run(api),
    recordReply: (waitingId, reply) => db.recordWaitingReply(waitingId, reply),
    isAnswer: async () => true,
    now: () => now,
    agreeReactions: () => agree
  }
  const ask = (sourceRef: string, personId: string | null = anna.id, title = 'Ship on Sunday') =>
    db.addWaiting({
      direction: 'on-them',
      title,
      personId,
      source: 'slack',
      sourceRef,
      agentSessionId: 'chat-1'
    })
  return {
    db,
    dm,
    api,
    deps,
    ask,
    onQuestion,
    at: (ms: number) => {
      now = ms
    }
  }
}

describe('reaction answers (hq-waiting-reactions)', () => {
  it('takes the person’s 👌 on the question in a DM as the answer «ok», marked as a reaction', async () => {
    const { db, deps, ask, onQuestion, api } = setup()
    const asked = ask(`slack:DANNA01:${QUESTION_TS}`)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    onQuestion.reactions.push({ name: 'ok_hand', users: [ANNA] })
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    const waiting = db.getWaiting(asked.id)
    expect(waiting?.reply).toBe('Ann Lee: :ok_hand: (a reaction on the question, no text)')
    expect(waiting?.replyTs).toBe(QUESTION_TS)
    expect(waiting?.replyAuthorId).toBe(ANNA)
    expect(waiting?.replyLink).toBe(`https://s.example/DANNA01/${QUESTION_TS}`)
    expect(api.reactions).toHaveBeenCalledWith('DANNA01', QUESTION_TS)
    // Taken once: the next pass neither reads nor records it again.
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
  })

  it('reads the reaction on the owner’s message a thread permalink points at, skin tone and all', async () => {
    const { db, deps, ask, onQuestion, api } = setup()
    const asked = ask(
      'https://acme.slack.com/archives/C0CHAN01/p1792184199000200?thread_ts=1792184000.000100&cid=C0CHAN01'
    )
    onQuestion.reactions.push({ name: '+1::skin-tone-3', users: [ANNA] })
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(api.reactions).toHaveBeenCalledWith('C0CHAN01', '1792184199.000200')
    expect(db.getWaiting(asked.id)?.reply).toContain(':+1:')
  })

  it('ignores reactions from others, the owner, other emoji, and on someone else’s message', async () => {
    const { db, deps, ask, onQuestion } = setup()
    const asked = ask('slack:C0CHAN01:1792184199.000300')
    onQuestion.reactions.push(
      { name: 'ok_hand', users: [BOB, OWNER] },
      { name: 'eyes', users: [ANNA] }
    )
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    onQuestion.reactions.push({ name: 'ok_hand', users: [ANNA] })
    onQuestion.user = BOB
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    expect(db.getWaiting(asked.id)?.replyTs).toBeNull()
  })

  it('needs the person in a channel, takes the other member in a DM', async () => {
    const { db, deps, ask, onQuestion, api } = setup()
    const inChannel = ask('slack:C0CHAN01:1792184199.000300', null)
    const inDm = ask(`slack:DANNA01:${QUESTION_TS}`, null, 'Release notes')
    onQuestion.reactions.push({ name: 'white_check_mark', users: [ANNA] })
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(inChannel.id)?.replyTs).toBeNull()
    expect(db.getWaiting(inDm.id)?.replyAuthorId).toBe(ANNA)
    expect(api.reactions).not.toHaveBeenCalledWith('C0CHAN01', expect.anything())
  })

  it('keeps a text answer as the answer, and still takes text that comes after a reaction', async () => {
    const { db, dm, deps, ask, onQuestion, at } = setup()
    const asked = ask(`slack:DANNA01:${QUESTION_TS}`)
    onQuestion.reactions.push({ name: 'ok_hand', users: [ANNA] })
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    dm.push({
      ts: ((ASKED_AT + 60_000) / 1000).toFixed(6),
      user: ANNA,
      text: 'Sunday works, after 10',
      threadTs: null,
      bot: false
    })
    at(ASKED_AT + 3 * 60_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(asked.id)?.reply).toBe('Ann Lee: Sunday works, after 10')
  })

  it('reads nothing when the list is empty or the question is old', async () => {
    const off = setup([])
    off.ask(`slack:DANNA01:${QUESTION_TS}`)
    off.onQuestion.reactions.push({ name: 'ok_hand', users: [ANNA] })
    expect(await pollHqSlackWaitingReplies(off.deps)).toBe(0)
    expect(off.api.reactions).not.toHaveBeenCalled()

    const old = setup()
    old.ask(`slack:DANNA01:${QUESTION_TS}`)
    old.onQuestion.reactions.push({ name: 'ok_hand', users: [ANNA] })
    old.at(ASKED_AT + 15 * 24 * 60 * 60_000)
    expect(await pollHqSlackWaitingReplies(old.deps)).toBe(0)
  })
})

describe('agree reaction settings and message refs', () => {
  it('parses the list from settings, default when unset, off when empty', () => {
    expect(hqWaitingAgreeReactions({})).toContain('ok_hand')
    expect(hqWaitingAgreeReactions({ hqWaitingAgreeReactions: ':ok_hand:, +1  done' })).toEqual([
      'ok_hand',
      '+1',
      'done'
    ])
    expect(hqWaitingAgreeReactions({ hqWaitingAgreeReactions: '' })).toEqual([])
  })

  it('gives the message’s own ts for a permalink, the ts as is for the short form', () => {
    expect(
      parseSlackMessageRef(
        'https://acme.slack.com/archives/C0CHAN01/p1792184199000200?thread_ts=1792184000.000100'
      )
    ).toEqual({ channel: 'C0CHAN01', ts: '1792184199.000200' })
    expect(parseSlackMessageRef('slack:DANNA01:1792184199.000100')).toEqual({
      channel: 'DANNA01',
      ts: '1792184199.000100'
    })
    expect(parseSlackMessageRef('clickup:DEV-1:9')).toBeNull()
  })
})
