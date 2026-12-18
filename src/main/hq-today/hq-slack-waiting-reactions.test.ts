import { describe, expect, it, vi } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import {
  hqWaitingAgreeReactions,
  isHqReactionReply,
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
const MIN = 60_000
const DAY = 24 * 60 * MIN

const tsOf = (ms: number): string => (ms / 1000).toFixed(6)

function setup(agree: readonly string[] = HQ_WAITING_AGREE_REACTIONS) {
  let now = ASKED_AT
  let id = 0
  let mechanical = false
  const db = new PulseDb(':memory:', { now: () => now, newId: () => `w${++id}` })
  const anna = db.upsertPerson({ name: 'Ann Lee', slackUserId: ANNA })
  const dm: SlackReadMessage[] = []
  /** Thread and top-level messages that conversations.replies sees, keyed by their thread. */
  const threads: SlackReadMessage[] = [
    { ts: QUESTION_TS, user: OWNER, text: 'Can we ship on Sunday?', threadTs: null, bot: false }
  ]
  /** Reactions per message ts. */
  const onMessage = new Map<string, SlackReactedMessage>()
  const react = (ts: string, name: string, users: string[], user = OWNER) => {
    const entry = onMessage.get(ts) ?? { user, text: 'question', reactions: [] }
    entry.reactions.push({ name, users })
    onMessage.set(ts, entry)
  }
  const api: SlackReadApi = {
    owner: OWNER,
    history: vi.fn(async (_channel: string, oldest: string) =>
      dm.filter((m) => Number(m.ts) > Number(oldest))
    ),
    replies: vi.fn(async (_channel: string, threadTs: string, oldest: string) =>
      threads.filter(
        (m) => (m.ts === threadTs || m.threadTs === threadTs) && Number(m.ts) > Number(oldest)
      )
    ),
    dmChannel: vi.fn(async (user: string) => (user === ANNA ? 'DANNA01' : null)),
    userName: vi.fn(async (user: string) => `slack-${user}`),
    permalink: vi.fn(async (channel: string, ts: string) => `https://s.example/${channel}/${ts}`),
    reactions: vi.fn(async (_channel: string, ts: string) => onMessage.get(ts) ?? null)
  }
  const deps: HqSlackWaitingDeps = {
    listOpen: () => db.listWaitings({ status: 'open' }),
    personSlackId: (personId) => db.getPerson(personId)?.slackUserId ?? null,
    knownName: (user) => (user === ANNA ? 'Ann Lee' : null),
    read: async (run) => run(api),
    recordReply: (waitingId, reply) => db.recordWaitingReply(waitingId, reply),
    isAnswer: async () => true,
    now: () => now,
    agreeReactions: () => agree,
    mechanical: () => mechanical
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
    threads,
    api,
    deps,
    ask,
    react,
    at: (ms: number) => {
      now = ms
    },
    setMechanical: () => {
      mechanical = true
    }
  }
}

describe('reaction answers (hq-waiting-reactions)', () => {
  it('takes the person’s 👌 on the question in a DM as the answer «ok», once', async () => {
    const { db, deps, ask, react } = setup()
    const asked = ask(`slack:DANNA01:${QUESTION_TS}`)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    react(QUESTION_TS, 'ok_hand', [ANNA])
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    const waiting = db.getWaiting(asked.id)
    expect(waiting && isHqReactionReply(waiting)).toBe(true)
    expect(waiting?.reply).toContain(':ok_hand:')
    expect(waiting?.replyTs).toBe(QUESTION_TS)
    expect(waiting?.replyAuthorId).toBe(ANNA)
    expect(waiting?.replyLink).toContain(QUESTION_TS)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
  })

  it('reads the owner’s message a thread permalink points at, skin tone and all', async () => {
    const { db, deps, ask, react } = setup()
    const asked = ask(
      'https://acme.slack.com/archives/C0CHAN01/p1792184199000200?thread_ts=1792184000.000100&cid=C0CHAN01'
    )
    react('1792184199.000200', '+1::skin-tone-3', [ANNA])
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(asked.id)?.reply).toContain(':+1:')
  })

  it('in an old thread takes the reaction on the new question, not the root or a later message', async () => {
    const { db, deps, ask, react, threads, at } = setup()
    const root = tsOf(ASKED_AT - 3 * DAY)
    const question = tsOf(ASKED_AT - MIN)
    threads.push(
      { ts: root, user: OWNER, text: 'Old topic', threadTs: root, bot: false },
      { ts: question, user: OWNER, text: 'And Sunday?', threadTs: root, bot: false }
    )
    const later = tsOf(ASKED_AT + MIN)
    threads.push({ ts: later, user: OWNER, text: 'Also, lunch?', threadTs: root, bot: false })
    const asked = ask(`slack:C0CHAN01:${root}`)
    react(root, 'ok_hand', [ANNA])
    react(later, '+1', [ANNA])
    at(ASKED_AT + 2 * MIN)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    react(question, 'white_check_mark', [ANNA])
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(asked.id)?.replyTs).toBe(question)
  })

  it('leaves a thread ref with two of the owner’s questions unanswered (Codex 08.12)', async () => {
    const { db, deps, ask, react, threads, at } = setup()
    const root = tsOf(ASKED_AT - 3 * DAY)
    const first = tsOf(ASKED_AT - 2 * MIN)
    const second = tsOf(ASKED_AT - MIN)
    threads.push(
      { ts: root, user: OWNER, text: 'Old topic', threadTs: root, bot: false },
      { ts: first, user: OWNER, text: 'Sunday?', threadTs: root, bot: false },
      { ts: second, user: OWNER, text: 'Lunch?', threadTs: root, bot: false }
    )
    // Two chats asked in one thread before this waiting was recorded: which one it is, the ref can't say.
    const asked = ask(`slack:C0CHAN01:${root}`)
    react(second, '+1', [ANNA])
    at(ASKED_AT + 2 * MIN)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    expect(db.getWaiting(asked.id)?.replyTs).toBeNull()
  })

  it('ignores reactions from others, the owner, other emoji, and on someone else’s message', async () => {
    const { db, deps, ask, react, threads } = setup()
    const own = tsOf(ASKED_AT - MIN)
    const theirs = tsOf(ASKED_AT - 2 * MIN)
    threads.push({ ts: own, user: OWNER, text: 'Ship?', threadTs: null, bot: false })
    const asked = ask(`slack:C0CHAN01:${own}`)
    react(own, 'ok_hand', [BOB, OWNER])
    react(own, 'eyes', [ANNA])
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    threads.push({ ts: theirs, user: BOB, text: 'Ship?', threadTs: null, bot: false })
    const other = ask(
      `https://acme.slack.com/archives/C0CHAN01/p${theirs.replace('.', '')}`,
      undefined,
      'Other'
    )
    react(theirs, 'ok_hand', [ANNA], BOB)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    expect(db.getWaiting(asked.id)?.replyTs).toBeNull()
    expect(db.getWaiting(other.id)?.replyTs).toBeNull()
  })

  it('needs the person in a channel, takes the other member in a DM', async () => {
    const { db, deps, ask, react } = setup()
    const inChannel = ask(`slack:C0CHAN01:${QUESTION_TS}`, null)
    const inDm = ask(`slack:DANNA01:${QUESTION_TS}`, null, 'Release notes')
    react(QUESTION_TS, 'white_check_mark', [ANNA])
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(inChannel.id)?.replyTs).toBeNull()
    expect(db.getWaiting(inDm.id)?.replyAuthorId).toBe(ANNA)
  })

  it('waits while a text answer is in its quiet minute, then the text is the answer', async () => {
    const { db, dm, deps, ask, react, at } = setup()
    const asked = ask(`slack:DANNA01:${QUESTION_TS}`)
    react(QUESTION_TS, 'ok_hand', [ANNA])
    dm.push({
      ts: tsOf(ASKED_AT + MIN),
      user: ANNA,
      text: 'No, Monday',
      threadTs: null,
      bot: false
    })
    at(ASKED_AT + MIN + 10_000)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(0)
    at(ASKED_AT + 3 * MIN)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(asked.id)?.reply).toContain('No, Monday')
  })

  it('still takes text after a reaction, even after the owner wrote again (mechanical feed)', async () => {
    const { db, dm, deps, ask, react, at, setMechanical } = setup()
    setMechanical()
    const asked = ask(`slack:DANNA01:${QUESTION_TS}`)
    dm.push({
      ts: tsOf(ASKED_AT + MIN),
      user: OWNER,
      text: 'Any news?',
      threadTs: null,
      bot: false
    })
    at(ASKED_AT + 2 * MIN)
    react(QUESTION_TS, 'ok_hand', [ANNA])
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    dm.push({
      ts: tsOf(ASKED_AT + 3 * MIN),
      user: ANNA,
      text: 'Wait, we ship on Monday',
      threadTs: null,
      bot: false
    })
    // Why: the mechanical match takes a text only when it shares a subject with the question.
    at(ASKED_AT + 5 * MIN)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(1)
    expect(db.getWaiting(asked.id)?.reply).toContain('Wait, we ship on Monday')
  })

  it('lets the reaction through once the text went to another question (mechanical feed)', async () => {
    const { db, dm, deps, ask, react, at, setMechanical } = setup()
    setMechanical()
    const older = ask(`slack:DANNA01:${QUESTION_TS}`)
    at(ASKED_AT + MIN)
    const newer = ask(`slack:DANNA01:${tsOf(ASKED_AT + MIN - 1_000)}`, undefined, 'Release notes')
    react(QUESTION_TS, 'ok_hand', [ANNA])
    dm.push({
      ts: tsOf(ASKED_AT + 2 * MIN),
      user: ANNA,
      text: 'Notes are ready',
      threadTs: null,
      bot: false
    })
    at(ASKED_AT + 4 * MIN)
    expect(await pollHqSlackWaitingReplies(deps)).toBe(2)
    expect(db.getWaiting(newer.id)?.reply).toContain('Notes are ready')
    expect(db.getWaiting(older.id)?.replyAuthorId).toBe(ANNA)
  })

  it('reads nothing when the list is empty or the question is old', async () => {
    const off = setup([])
    off.ask(`slack:DANNA01:${QUESTION_TS}`)
    off.react(QUESTION_TS, 'ok_hand', [ANNA])
    expect(await pollHqSlackWaitingReplies(off.deps)).toBe(0)

    const old = setup()
    const asked = old.ask(`slack:DANNA01:${QUESTION_TS}`)
    old.react(QUESTION_TS, 'ok_hand', [ANNA])
    old.at(ASKED_AT + 15 * DAY)
    expect(await pollHqSlackWaitingReplies(old.deps)).toBe(0)
    expect(old.db.getWaiting(asked.id)?.replyTs).toBeNull()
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
