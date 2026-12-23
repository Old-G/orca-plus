import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqRouterModeSettings } from '../../shared/hq-router-mode'
import { hqRouterModeUpdate } from '../../shared/hq-router-mode'
import { readHqIntake } from '../../shared/hq-slack-intake'
import { HQ_MR_HOST } from '../../shared/hq-mr-watch'
import { HQ_REACTION_REPLY_MARK } from '../../shared/hq-waiting-replies'
import type { PulseBellInput } from '../../shared/pulse-bell'
import type { PulseWaiting } from '../../shared/pulse-types'
import { createHqReplyRouting } from '../hq-routing/hq-routing-replies'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqExternalAskCard, hqExternalIntake, type HqExternalCardDeps } from './hq-external-card'
import { hqPassMarkedAnswers } from './hq-intake-answers'
import { forwardOrKeepHqMrNote } from './hq-mr-note-by-hand'
import { deliverToClosedAsker, forwardHqWaitingReply } from './hq-reply-forward'
import {
  hqAnswerByHand,
  hqAutoAnswerDelivery,
  hqKeepsUnreadAnswer,
  passHqMarkedAnswer
} from './hq-router-answer-by-hand'
import { bindHqRouterMode } from './hq-router-mode'
import { passHqWaitingReply, type HqWaitingReplyPassDeps } from './hq-waiting-reply-pass'

const SAID = 1_792_184_260_000
const TS = '1792184260.000000'
const LATER = '1792184320.000000'

let db: PulseDb
let saved: HqRouterModeSettings
let sent: string[]

beforeEach(() => {
  db = new PulseDb(':memory:')
  saved = {}
  sent = []
  bindHqRouterMode(() => saved)
})
afterEach(() => bindHqRouterMode(null))

const press = (mode: 'auto' | 'manual' | 'pause', at: number): void => {
  saved = hqRouterModeUpdate(saved, mode, at)
}

function answered(text = 'Sun–Thu'): PulseWaiting {
  const waiting = db.addWaiting({
    direction: 'on-them',
    title: 'Phone hours?',
    source: 'slack',
    sourceRef: 'slack:DANN001:1792184199.000100',
    agentSessionId: 'chat-1'
  })
  return db.recordWaitingReply(waiting.id, { text, author: 'Ann', ts: TS })!
}

const stored = (id: string): PulseWaiting => db.listWaitings({}).find((w) => w.id === id)!

const passDeps = (): HqWaitingReplyPassDeps => ({
  listOpen: () => db.listWaitings({ status: 'open' }),
  deliver: async (waiting, _prompt, valid) => {
    if (!valid()) {
      return null
    }
    sent.push(waiting.agentSessionId ?? '')
    return true
  },
  markDelivered: (id, ts) => void db.markWaitingReplyDelivered(id, ts)
})

/** The automatic forward as the app wires it: `during` runs between its start and its send. */
const forward = (waiting: PulseWaiting, during: () => void = () => undefined) => {
  const deps = passDeps()
  return forwardHqWaitingReply(
    {
      mechanical: () => true,
      pass: (id, ts, prompt) =>
        passHqWaitingReply(
          {
            ...deps,
            receipt: async () => {
              during()
              return false
            },
            deliver: hqAutoAnswerDelivery(deps.deliver)
          },
          id,
          ts,
          prompt
        ),
      liveChat: (id) => id,
      leadOf: () => null,
      deliver: async () => false,
      reopen: async () => false,
      markDelivered: deps.markDelivered,
      chatName: (id) => id,
      journal: () => undefined,
      now: Date.now
    },
    waiting
  )
}

describe('a person’s answer in the router modes', () => {
  it('manual mode keeps a person answer on its card until a press', async () => {
    const waiting = answered()
    press('manual', SAID - 1)
    expect(await forward(waiting)).toBe('kept')
    press('auto', SAID + 1)
    expect(await forward(waiting)).toBe('kept')
    expect(sent).toEqual([])
    expect(stored(waiting.id)).toMatchObject({ reply: 'Sun–Thu', replyDeliveredAt: null })

    press('manual', SAID + 2)
    expect(await passHqWaitingReply(passDeps(), waiting.id, TS)).toMatchObject({ ok: true })
    expect(sent).toEqual(['chat-1'])
  })

  it('Manual pressed while the answer is on its way stops it', async () => {
    const waiting = answered()
    expect(await forward(waiting, () => press('manual', SAID + 1))).toBe('no-chat')
    expect(sent).toEqual([])
    expect(stored(waiting.id).replyDeliveredAt).toBeNull()
  })

  it('goes by itself in Auto and with no mode picked', async () => {
    expect(await forward(answered())).toBe('passed')
    press('auto', SAID - 1)
    db = new PulseDb(':memory:')
    expect(await forward(answered())).toBe('passed')
    expect(sent).toEqual(['chat-1', 'chat-1'])
  })

  it.each(['pause', 'unreadable'])('%s holds it as Manual does', async (mode) => {
    const waiting = answered()
    if (mode === 'pause') {
      press('pause', SAID - 1)
    } else {
      bindHqRouterMode(() => {
        throw new Error('settings are gone')
      })
    }
    expect(await forward(waiting)).toBe('kept')
    expect(sent).toEqual([])
  })

  it('a closed asker is neither reopened nor replaced in Manual', async () => {
    press('manual', SAID - 1)
    const step = vi.fn(async () => true)
    const took = await deliverToClosedAsker(
      {
        leadOf: () => 'lead-1',
        deliver: step,
        reopen: step,
        replace: async () => {
          await step()
          return 'chat-2'
        },
        chatName: (id) => id
      },
      answered(),
      'chat-1',
      'prompt'
    )
    expect(took).toBeNull()
    expect(step).not.toHaveBeenCalled()
  })

  it('the reply rule neither passes nor settles it, and its card shows at once', async () => {
    const waiting = answered('thanks')
    press('manual', SAID - 1)
    const judge = vi.fn(async () => 'NOISE')
    const skip = vi.fn()
    const replies = createHqReplyRouting({
      listWaitings: () => db.listWaitings({ direction: 'on-them' }),
      byHand: hqAnswerByHand,
      judge,
      pass: async () => ({ ok: true }),
      skip,
      address: () => null,
      asked: () => null,
      roomOf: async () => 'acme',
      personName: () => 'Ann',
      pulse: { list: (query) => db.listJournal(query), record: (rows) => db.recordJournal(rows) },
      now: Date.now,
      log: () => undefined
    })
    expect(replies.note(waiting)).toEqual({ hold: false, why: null })
    for (const rule of [null, { do: 'send_to_asking_session' as const, since: null }]) {
      expect(await replies.route(rule, { dryRun: false })).toEqual([])
    }
    expect(judge).not.toHaveBeenCalled()
    expect(skip).not.toHaveBeenCalled()
  })

  it('a newer answer waits behind the kept one unless it carries all of it', () => {
    const waiting = answered()
    const next = { text: 'and Friday', author: 'Ann', ts: LATER }
    expect(hqKeepsUnreadAnswer(waiting, next)).toBe(false)
    press('manual', SAID - 1)
    expect(hqKeepsUnreadAnswer(waiting, next)).toBe(true)
    expect(hqKeepsUnreadAnswer(waiting, { ...next, parts: [TS, LATER] })).toBe(false)
    press('auto', SAID + 1)
    expect(hqKeepsUnreadAnswer(waiting, next)).toBe(true)
  })

  it('a 👾 on it leaves it on its card, with no second card', async () => {
    const waiting = answered()
    press('manual', SAID - 1)
    const mark = {
      channel: 'DANN001',
      ts: TS,
      threadTs: null,
      author: 'Ann',
      authorSlackId: null,
      text: 'Sun–Thu',
      at: SAID,
      intakeMark: true
    }
    const noteMark = vi.fn()
    const routed = await hqPassMarkedAnswers(
      {
        passAnswer: (id, ts) => passHqMarkedAnswer(passDeps(), stored(id), id, ts, null),
        noteMark,
        now: () => SAID + 1_000
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the pass reads
      [mark as unknown as Parameters<typeof hqPassMarkedAnswers>[1][number]],
      [{ channel: 'DANN001', authorSlackId: null, at: SAID, ts: TS, waitingId: waiting.id }],
      60_000
    )
    expect(routed.size).toBe(0)
    expect(sent).toEqual([])
    expect(noteMark).not.toHaveBeenCalled()
    expect(stored(waiting.id).replyDeliveredAt).toBeNull()
  })
})

it('a 👾 made after the answer reached its chat is routed in Manual too', async () => {
  const waiting = answered()
  expect(await passHqWaitingReply(passDeps(), waiting.id, TS)).toMatchObject({ ok: true })
  press('manual', SAID - 1)
  const delivered = stored(waiting.id)
  const markedAfter = (delivered.replyDeliveredAt ?? 0) + 1
  expect(await passHqMarkedAnswer(passDeps(), delivered, waiting.id, TS, markedAfter)).toBe(
    'delivered'
  )
  expect(sent).toEqual(['chat-1'])
})

it('a reaction is as old as when it was seen, not as the question it is on', () => {
  const reaction = { ...answered(HQ_REACTION_REPLY_MARK), repliedAt: SAID + 2 }
  press('manual', SAID - 1)
  press('auto', SAID + 1)
  expect(hqAnswerByHand(reaction)).toBe(false)
  expect(hqAnswerByHand({ ...reaction, reply: 'Sun–Thu' })).toBe(true)
  press('manual', SAID + 3)
  expect(hqAnswerByHand(reaction)).toBe(true)
})

it('a 👾 on an answer to a question no chat asked leaves it on its card too', async () => {
  press('manual', SAID - 1)
  const waiting = db.addWaiting({
    direction: 'on-them',
    title: 'Phone hours?',
    source: 'slack',
    sourceRef: 'slack:DANN001:1792184199.000100'
  })
  const answer = db.recordWaitingReply(waiting.id, { text: 'Sun–Thu', author: 'Ann', ts: TS })
  expect(await passHqMarkedAnswer(passDeps(), answer, waiting.id, TS, null)).toBe('by-hand')
  expect(sent).toEqual([])
})

describe('an MR comment in the router modes', () => {
  const note = {
    noteId: '77',
    mrTitle: 'Orders',
    mrUrl: `https://${HQ_MR_HOST}/acme/api/-/merge_requests/12`,
    link: `https://${HQ_MR_HOST}/acme/api/-/merge_requests/12#note_77`,
    author: 'Ann',
    text: 'Please rename this column',
    project: 'acme-api'
  }
  const source = {
    link: note.link,
    author: 'Ann',
    text: note.text,
    label: '!12 Orders',
    at: SAID
  }
  const run = (during: () => void = () => undefined, text = note.text) => {
    const added: PulseBellInput[] = []
    const cards: HqExternalCardDeps = {
      cards: () =>
        added.map((item, i) => ({
          id: String(i),
          refId: item.refId ?? null,
          dedupeKey: item.dedupeKey ?? null
        })),
      add: (item) => void added.push(item),
      rewrite: () => undefined,
      chatTitle: () => 'orders chat',
      ask: async () => null,
      noteCheck: () => 0,
      now: () => SAID + 1_000
    }
    const go = () =>
      forwardOrKeepHqMrNote(
        {
          forwarded: () => false,
          deliver: async (chat, _prompt, validate) => {
            during()
            validate()
            sent.push(chat)
            return true
          },
          chatName: (id) => id,
          journal: () => undefined,
          now: Date.now
        },
        { cards: () => cards, owner: () => 'me', log: () => undefined },
        'chat-1',
        { ...note, text },
        { ...source, text }
      )
    return { added, go }
  }

  it('manual mode keeps an MR comment as a card for its branch chat', async () => {
    press('manual', SAID - 1)
    const { added, go } = run()
    expect(await go()).toBe('card')
    press('auto', SAID + 1)
    expect(await go()).toBe('card')
    expect(sent).toEqual([])
    expect(added).toHaveLength(1)
    expect(readHqIntake(added[0]?.refId ?? null)).toMatchObject({
      text: note.text,
      byHand: true,
      route: { target: 'chat-1', auto: false, askFirst: true }
    })
  })

  it('a hub journal step raises no card in Manual, so none is there to close', async () => {
    press('manual', SAID - 1)
    const step =
      '**Отозвано: main moved ahead** — @ann\n\n<sub>Журнал MCP к hub: запись о шаге, не обсуждение.</sub>'
    const { added, go } = run(undefined, step)
    expect(await go()).toBe('card')
    expect(added).toEqual([])
    expect(sent).toEqual([])
  })

  it('a card made while the mode was unreadable is not sent once it reads as Auto', async () => {
    bindHqRouterMode(() => {
      throw new Error('settings are gone')
    })
    const { added, go } = run()
    expect(await go()).toBe('card')
    press('auto', SAID - 1)
    bindHqRouterMode(() => saved)
    expect(await go()).toBe('card')
    expect(sent).toEqual([])
    expect(added).toHaveLength(1)
  })

  it('Manual pressed before the send turns it into the card', async () => {
    const { added, go } = run(() => press('manual', SAID + 1))
    expect(await go()).toBe('card')
    expect(sent).toEqual([])
    expect(added).toHaveLength(1)
  })

  it('any external card from Manual stays by hand after the return to Auto', () => {
    expect(hqExternalIntake(source)?.byHand).toBeUndefined()
    press('manual', SAID - 1)
    press('auto', SAID + 1)
    expect(hqExternalIntake(source)?.byHand).toBe(true)
    expect(hqExternalIntake({ ...source, at: SAID + 2 })?.byHand).toBeUndefined()
  })

  it('a card whose work check outlived the press of Manual stays by hand', async () => {
    const added: PulseBellInput[] = []
    const cards: HqExternalCardDeps = {
      cards: () => [],
      add: (item) => void added.push(item),
      rewrite: () => undefined,
      chatTitle: () => null,
      ask: async () => {
        press('manual', SAID + 1)
        return '{"work": 1}'
      },
      noteCheck: () => 0,
      now: () => SAID + 1_000
    }
    await hqExternalAskCard(cards, source, null, new Set())
    expect(added).toHaveLength(1)
    expect(readHqIntake(added[0]?.refId ?? null)?.byHand).toBe(true)
  })

  it('goes to the chat in Auto', async () => {
    const { added, go } = run()
    expect(await go()).toBe('sent')
    expect(sent).toEqual(['chat-1'])
    expect(added).toEqual([])
  })
})
