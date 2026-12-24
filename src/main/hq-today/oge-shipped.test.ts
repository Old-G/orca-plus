import { beforeEach, expect, it, vi } from 'vitest'
import {
  db,
  commands,
  watch,
  phone,
  add,
  oge,
  send,
  close,
  later,
  open,
  actionOf,
  comment,
  linkOf,
  slackRows,
  slackKept,
  setEngine,
  setFolds
} from './oge-actions.test-fixture'
import { hqIntakeBellItem, readHqIntake } from '../../shared/hq-slack-intake'
import { hqJoinDm } from '../../shared/hq-dm-burst-parts'
import { capture } from './hq-legacy-route-host.test-fixture'
import type * as OgeFolds from './oge-folds'

beforeEach(async () => {
  setFolds((await vi.importActual<typeof OgeFolds>('./oge-folds')).OGE_FOLDS)
})
const cardsShown = () => commands.pulseReadInbox(false)
const cardWith = async (id: string) =>
  (await cardsShown()).find(
    (item) => item.id === id || item.engine?.members.some((member) => member.id === id)
  )!
const openNotes = () => db.listWaitings({ status: 'open' })

it.each([
  ['Slack', slackRows, () => slackKept],
  ['ClickUp', () => [comment(1, 'clickup'), comment(2, 'clickup')], () => linkOf(1, 'clickup')]
])('an edited draft of one request never closes another: %s', async (_, rows, kept) => {
  const ids = rows()
  await oge(ids)
  capture.sent = null
  capture.settlement = 'pending'
  expect(await send(await cardWith(ids[0]))).toMatchObject({ intakeStatus: 'pending' })
  capture.settlement = 'accepted'
  capture.drainedText = kept()
  try {
    await oge([ids[0]])
    for (const id of ids) {
      await send(db.getInboxItem(id)!, 'c1', { check: true })
    }
  } finally {
    capture.drainedText = null
  }
  expect(ids.map(actionOf)[1]).toBeNull()
  expect((await cardsShown()).map((item) => item.id)).toContain(ids[1])
  expect(db.intake.turns.lookup(readHqIntake(db.getInboxItem(ids[1])!.refId)!)).toBeNull()
})

it('Later keeps a note per request, and one edited since keeps its own', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  for (const card of await cardsShown()) {
    expect(await later(card)).toEqual({ ok: true })
  }
  const row = db.getInboxItem(ids[1])!
  const edited = hqIntakeBellItem({ ...readHqIntake(row.refId)!, text: 'said another way' })
  db.setInboxCard(ids[1], { title: edited.title, body: null, refId: edited.refId ?? null })
  setEngine('orca')
  await watch.check()
  await close(db.getInboxItem(ids[0])!, 'skipped')
  expect(openNotes().map((note) => note.sourceRef)).toEqual(['slack:D1:1800000002.000100'])
  await close(db.getInboxItem(ids[1])!, 'skipped')
  expect(openNotes()).toEqual([])
})

it.each(['skipped', 'done'])(
  'a request of one file has a card of its own, and %s on another leaves it',
  async (action) => {
    const ids = [add(1), add(2, { text: '', files: ['label.pdf'], summary: 'label.pdf' })]
    await oge(ids)
    const file = await cardWith(ids[1])
    expect(file.engine?.members.map(({ id }) => id)).toEqual([ids[1]])
    expect(file.body).toContain('label.pdf')
    const other = await cardWith(ids[0])
    await (action === 'done'
      ? phone('pulse.markInboxDone', { id: other.id, action, confirmedRef: other.refId })
      : close(other, action))
    expect(ids.map(actionOf)).toEqual([action, null])
    expect((await cardsShown()).map((item) => item.id)).toEqual([ids[1]])
  }
)

it.each(['orca', 'oge'] as const)(
  'one card acts the same with the old router and with OGE: %s',
  async (now) => {
    const ids = [1, 2, 3, 4, 5].map((n) => add(n))
    const [sent, skipped, done, kept, burst] = ids
    const said = [
      readHqIntake(db.getInboxItem(burst)!.refId)!,
      { ...readHqIntake(db.getInboxItem(add(6))!.refId)!, text: 'and one more thing for you' }
    ]
    db.markInboxDone(db.listInbox()[0].id, 'done')
    const joined = hqIntakeBellItem(hqJoinDm(said))
    db.setInboxCard(burst, { title: joined.title, body: null, refId: joined.refId ?? null })
    await oge(ids)
    setEngine(now)
    await watch.check()
    const cards = await cardsShown()
    expect(cards).toHaveLength(5)
    expect(cards.map((card) => card.engine?.members.length)).toEqual(
      cards.map(() => (now === 'oge' ? 1 : undefined))
    )
    const pressed = (id: string) => cards.find((card) => card.id === id)!

    expect(await send(pressed(sent))).toMatchObject({ ok: true })
    await close(pressed(sent), 'sent', 'c1')
    expect(capture.committed).toHaveLength(1)
    expect(capture.committed[0]).toContain('message 1')
    expect(capture.committed[0]).not.toContain('message 2')
    await later(pressed(skipped))
    await later(pressed(kept))
    await close(pressed(skipped), 'skipped')
    const over = { id: done, action: 'done', confirmedRef: pressed(done).refId }
    await phone('pulse.markInboxDone', over)
    expect(ids.map(actionOf)).toEqual(['sent', 'skipped', 'done', null, null])
    expect(openNotes().map((note) => note.sourceRef)).toEqual(['slack:D1:1800000004.000100'])

    // One row of two messages whose draft was edited: with Old it closes whole.
    capture.sent = null
    capture.settlement = 'pending'
    expect(await send(pressed(burst))).toMatchObject({ intakeStatus: 'pending' })
    capture.settlement = 'accepted'
    capture.drainedText = 'my own words'
    try {
      expect(await send(pressed(burst), 'c1', { check: true })).toMatchObject({ ok: true })
    } finally {
      capture.drainedText = null
    }
    expect(actionOf(burst)).toBe('sent')
    expect(open()).toEqual([kept])
  }
)

it('a note closes with its own card, also when another card has the same link', async () => {
  setEngine('orca')
  await watch.check()
  const permalink = 'https://acme.slack.com/archives/D1/p1'
  const ids = [add(1, { permalink, text: 'same words' }), add(2, { permalink, text: 'same words' })]
  await later(db.getInboxItem(ids[0])!)
  await close(db.getInboxItem(ids[0])!, 'skipped')
  expect(openNotes()).toEqual([])
  expect(open()).toEqual([ids[1]])
})
