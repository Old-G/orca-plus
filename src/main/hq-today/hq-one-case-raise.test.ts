import { afterEach, beforeEach, expect, it } from 'vitest'
import type { HqCaseAsk, HqCaseVerdict } from '../../shared/hq-one-case'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake
} from '../../shared/hq-slack-intake'
import { INBOX_GONE_ACTION } from '../orca-plus/pulse/pulse-inbox'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { encryptPushPayload, generateVapidKeys } from '../orca-plus/web-push/web-push-crypto'
import type { sendWebPush } from '../orca-plus/web-push/web-push-sender'
import { bellPushOf, WebPushService } from '../orca-plus/web-push/web-push-service'
import type { WebPushStore } from '../orca-plus/web-push/web-push-store'
import { RuntimePulseCommands } from '../runtime/runtime-pulse-commands'
import type { HqDmTalkState, HqDmTalkStore } from './hq-dm-owner-talk-store'
import { pollHqSlackIntake } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

const T0 = 1792600100
const MIN = 60
const HEAD = 'Посмотри договор с Acme'
const ASK = 'Можешь ещё проверить смету?'
const TALK = 'он лежит в общей папке'
const tsOf = (at: number) => `${T0 + at}.000100`
const keyOf = (at: number) => hqIntakeKey({ channel: 'D0ANN01', ts: tsOf(at) })

let db: PulseDb
let now = 0
beforeEach(() => {
  now = T0 * 1000
  db = new PulseDb(':memory:', { now: () => now })
})
afterEach(() => db.close())

/** Ann's DM polled into the real inbox; the model joins every later line to her first card. */
function dm() {
  const said: HqIntakeDraft[] = []
  const lost = new Set<string>()
  let state: HqDmTalkState = { held: [], answered: {} }
  let store: HqDmTalkStore = { read: () => state, write: (next) => void (state = next) }
  let during = () => {}
  const rows = () => db.listInbox({ kind: HQ_INTAKE_KIND, includeDone: true })
  const model = async ({ cards, fresh }: HqCaseAsk) => {
    during()
    return new Map<string, HqCaseVerdict>(
      fresh.map(({ id }) => [id, { same: cards[0]?.id ?? null, talk: false }])
    )
  }
  return {
    ann: (at: number, text: string) => {
      const old = said.findIndex((one) => one.ts === tsOf(at))
      said.splice(old === -1 ? said.length : old, old === -1 ? 0 : 1, {
        channel: 'D0ANN01',
        ts: tsOf(at),
        threadTs: null,
        author: 'Ann',
        authorSlackId: 'UANN',
        venue: 'dm',
        directRequest: true,
        via: 'mention',
        text,
        links: [],
        files: [],
        permalink: null,
        at: (T0 + at) * 1000
      })
    },
    lose: (at: number, on = true) => void (on ? lost.add(tsOf(at)) : lost.delete(tsOf(at))),
    during: (run: () => void) => void (during = run),
    restart: () => void (store = { ...store }),
    poll: async (at: number) => {
      now = (T0 + at) * 1000
      const sent = said.filter((one) => one.at <= now && !lost.has(one.ts))
      const talk = sent.map(({ ts, at: when, threadTs, text }) => ({
        ts,
        at: when,
        root: threadTs,
        mine: false,
        text
      }))
      await pollHqSlackIntake({
        read: async (run) =>
          run({
            marked: async () => ({ drafts: [], complete: true }),
            mentioned: async () => sent.map((one) => ({ ...one, talk }))
          }),
        // As in register-hq-slack-intake: a direct card the poll closed by itself is not raised.
        raised: () =>
          new Map(
            rows()
              .filter((row) => row.doneAction !== INBOX_GONE_ACTION)
              .map((row) => [row.dedupeKey ?? '', row.refId])
          ),
        handled: () =>
          new Set(rows().flatMap((row) => (row.doneAt === null ? [] : [row.dedupeKey ?? '']))),
        open: () => new Map(db.listInbox().map((row) => [row.dedupeKey ?? '', row.refId])),
        guess: async () => ({ repoId: null, project: null, summary: '' }),
        localRequests: () => true,
        addDirect: (card) => void db.addInboxItem(hqIntakeBellItem(card)),
        slackAccount: () => 'a',
        ownerTalk: () => store,
        sameCase: model,
        threadState: () => ({ handled: false, waiting: false, ours: [] }),
        noteMark: () => {},
        sync: (kind, items, seen) => void db.syncInboxKind(kind, items, seen),
        now: () => now
      })
    }
  }
}

const kinds = () => db.listEventsSince(0, 500).map((event) => event.kind)
const raises = () => kinds().filter((kind) => kind === 'inbox.raised').length

/** The first card was seen and read; what came since is polled. */
async function readCard() {
  const chat = dm()
  chat.ann(0, HEAD)
  await chat.poll(1)
  const [first] = db.listInbox()
  db.markInboxRead(first.id)
  return { chat, first }
}

it('a joined request raises its card once: the same row, unread, moved to now', async () => {
  const { chat, first } = await readCard()
  chat.ann(20 * MIN, TALK)
  chat.ann(21 * MIN, ASK)
  await chat.poll(22 * MIN)
  const [row, ...rest] = db.listInbox()
  expect(rest).toEqual([])
  expect(row).toMatchObject({ id: first.id, readAt: null, createdAt: now })
  expect(readHqIntake(row.refId)?.text).toBe([HEAD, TALK, ASK].join('\n'))
  expect(row.body).toContain([HEAD, TALK, ASK].join('\n'))
  expect(raises()).toBe(1)
  const raisedAt = now
  db.markInboxRead(row.id)
  await chat.poll(23 * MIN)
  chat.restart()
  await chat.poll(24 * MIN)
  chat.ann(21 * MIN, `${ASK} Срочно`)
  await chat.poll(25 * MIN)
  chat.lose(21 * MIN)
  await chat.poll(26 * MIN)
  chat.lose(21 * MIN, false)
  await chat.poll(27 * MIN)
  expect(raises()).toBe(1)
  expect(db.listInbox()).toMatchObject([{ id: first.id, createdAt: raisedAt }])
  expect(db.listInbox()[0].readAt).not.toBeNull()
})

it('a joined remark leaves the card as read as it was', async () => {
  const { chat, first } = await readCard()
  const before = db.listInbox()[0]
  chat.ann(20 * MIN, TALK)
  await chat.poll(22 * MIN)
  const [row] = db.listInbox()
  expect(readHqIntake(row.refId)?.more).toEqual([tsOf(20 * MIN)])
  expect(row).toMatchObject({ id: first.id, readAt: before.readAt, createdAt: before.createdAt })
  expect(raises()).toBe(0)
})

it('a request without a question word raises the card too', async () => {
  const { chat, first } = await readCard()
  chat.ann(20 * MIN, 'Нужен ещё доступ к CRM')
  await chat.poll(21 * MIN)
  expect(db.listInbox()).toMatchObject([{ id: first.id, readAt: null }])
  expect(raises()).toBe(1)
})

it('a row changed during the poll is raised by the next one', async () => {
  const { chat, first } = await readCard()
  chat.ann(20 * MIN, ASK)
  chat.during(() => {
    const card = readHqIntake(db.getInboxItem(first.id)?.refId ?? null)!
    const { title, body, refId } = hqIntakeBellItem({ ...card, summary: 'changed' })
    db.setInboxCard(first.id, { title, body: body ?? null, refId: refId ?? null })
  })
  await chat.poll(21 * MIN)
  expect(raises()).toBe(0)
  chat.during(() => {})
  await chat.poll(22 * MIN)
  expect(raises()).toBe(1)
  expect(db.listInbox()).toMatchObject([{ id: first.id, readAt: null }])
})

it('a request that came while its card was skipped gets a card of its own', async () => {
  const { chat, first } = await readCard()
  chat.ann(20 * MIN, ASK)
  chat.during(() => void db.markInboxDone(first.id, 'skipped'))
  await chat.poll(21 * MIN)
  await chat.poll(22 * MIN)
  expect(db.listInbox().map((row) => readHqIntake(row.refId)?.text)).toEqual([ASK])
})

it('what the owner pressed before the raise neither reads nor closes the card', async () => {
  const { chat, first } = await readCard()
  chat.ann(20 * MIN, ASK)
  await chat.poll(21 * MIN)
  const commands = new RuntimePulseCommands(() => db)
  expect(commands.pulseMarkInboxRead(first.id, first.refId).readAt).toBeNull()
  for (const ref of [first.refId, null, undefined]) {
    expect(() => commands.pulseMarkSeenInboxDone(first.id, 'skipped', ref)).toThrow(/changed/)
  }
  const [row] = db.listInbox()
  expect(commands.pulseMarkSeenInboxDone(row.id, 'skipped', row.refId).doneAt).not.toBeNull()
})

it('a chat that got the card before the raise leaves the request on a new card', async () => {
  const { chat, first } = await readCard()
  chat.ann(20 * MIN, ASK)
  await chat.poll(21 * MIN)
  expect(db.intake.finishDirectSend(first.id, readHqIntake(first.refId)!)).toBe(true)
  await chat.poll(22 * MIN)
  expect(db.listInbox().map((row) => [row.dedupeKey, readHqIntake(row.refId)?.text])).toEqual([
    [keyOf(20 * MIN), ASK]
  ])
  expect(kinds().filter((kind) => kind === 'inbox.added')).toHaveLength(2)
  expect(raises()).toBe(1)
})

type Sent = { title: string; body: string; tag: string }

function phone() {
  const vapid = generateVapidKeys()
  const sent: Sent[] = []
  const subscription = {
    deviceId: 'phone',
    endpoint: 'https://push.example.com/a',
    keys: { p256dh: vapid.publicKey, auth: Buffer.alloc(16, 1).toString('base64url') },
    appUrl: 'https://mac.example.com/web-index.html',
    createdAt: 0
  }
  const send: typeof sendWebPush = async ({ payload, subscription: to }) => {
    encryptPushPayload(Buffer.from(JSON.stringify(payload)), to.keys)
    sent.push(Reflect.get(payload, 'notification'))
    return 'sent'
  }
  const service = new WebPushService({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sending reads only these two.
    store: { list: () => [subscription], vapid: () => vapid } as unknown as WebPushStore,
    isDevicePaired: () => true,
    isOwnerAtMac: () => false,
    openBellCount: () => 1,
    now: () => now,
    send
  })
  let seq = 0
  const drain = async (starting = false) => {
    for (const event of db.listEventsSince(seq, 500)) {
      seq = event.seq
      const push = bellPushOf(event, starting)
      if (push) {
        await service.notifyBellItem(push.item, push.news)
      }
    }
  }
  return { sent, drain }
}

it('the phone hears each joined request once, in its own words, under a tag of its own', async () => {
  const { sent, drain } = phone()
  const { chat } = await readCard()
  await drain()
  chat.ann(20 * MIN, TALK)
  await chat.poll(21 * MIN)
  await drain()
  expect(sent).toHaveLength(1)
  chat.ann(30 * MIN, ASK)
  await chat.poll(31 * MIN)
  // The first minutes of a run are quiet for what the last one announced; a raise never is that.
  await drain(true)
  chat.ann(40 * MIN, 'И когда пришлёшь ответ?')
  await chat.poll(41 * MIN)
  await chat.poll(42 * MIN)
  await drain()
  expect(sent.slice(1).map((one) => one.body)).toEqual([ASK, 'И когда пришлёшь ответ?'])
  expect(new Set(sent.map((one) => one.tag)).size).toBe(3)
})

it('a push longer than one record keeps both ends of its words', async () => {
  const { sent, drain } = phone()
  const { chat } = await readCard()
  chat.ann(20 * MIN, `Проверь ${'смету 📎 "'.repeat(300)} до пятницы?`)
  await chat.poll(21 * MIN)
  await drain()
  const [, raised] = sent
  expect(raised.body).toMatch(/^Проверь смету[^]* … [^]*до пятницы\?$/u)
  expect(raised.body).not.toContain('\uFFFD')
  expect(raised.body.isWellFormed()).toBe(true)
})
