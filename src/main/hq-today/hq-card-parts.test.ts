import { beforeEach, expect, it, vi } from 'vitest'
import {
  add,
  actionOf,
  call,
  chosenOf,
  close,
  commands,
  db,
  open,
  repo2,
  restart,
  send,
  tabs
} from './oge-actions.test-fixture'
import { hqJoinDm } from '../../shared/hq-dm-burst'
import { HQ_INTAKE_KIND, hqIntakeBellItem, readHqIntake } from '../../shared/hq-slack-intake'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { capture } from './hq-legacy-route-host.test-fixture'
import type * as HqIntakeThread from './hq-intake-thread'

const slack = vi.hoisted(() => ({ said: null as string | null }))
vi.mock('./hq-intake-thread', async (original) => ({
  ...(await original<typeof HqIntakeThread>()),
  withWholeThread: async (card: HqIntake) =>
    slack.said ? { ...card, text: `${card.text}\n${slack.said}` } : card
}))
vi.mock('../hq-project-pages/hq-project-pages', () => ({
  listHqProjectPages: async () => [
    { repoId: 'repo', slug: 'exporter' },
    { repoId: 'repo2', slug: 'store' }
  ]
}))

const TREES = { exporter: 'repo::/repo', store: 'repo2::/repo2' }
const BOTH = ['exporter', 'store']
const itemOf = (id: string) => db.getInboxItem(id)!
const toBoth = (id: string, over: object = {}, slugs: unknown = BOTH) =>
  call('hqIntake:sendToProjects', slugs, { ...chosenOf(itemOf(id)), ...over })
const partsOf = (id: string) => call('hqIntake:cardParts', chosenOf(itemOf(id)))
const leave = (id: string, slug: string) =>
  call('hqIntake:leaveCardPart', slug, chosenOf(itemOf(id)))
const badge = (id: string) => !!readHqIntake(itemOf(id).refId)?.deliveryPending
const states = (exporter: string, store: string) => ({
  state: 'parts',
  parts: [
    expect.objectContaining({ slug: 'exporter', state: exporter }),
    expect.objectContaining({ slug: 'store', state: store })
  ]
})
const lead = (sessionId: string, project: keyof typeof TREES) => {
  const worktreeId = TREES[project]
  commands.pulseChats().setRole({ sessionId, role: 'lead', at: 1 })
  db.noteSessions([
    {
      sessionId,
      address: null,
      agent: 'claude',
      worktreeId,
      workspace: 'work',
      project,
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      state: 'waiting',
      at: Date.now()
    }
  ])
  tabs[worktreeId] = [
    ...(tabs[worktreeId] ?? []),
    { id: `tab-${sessionId}`, contentType: 'agent-session', entityId: sessionId }
  ]
}
/** `store` has two open leads, so its part stops until the owner picks one. */
const oneStops = async (over: object = {}) => {
  lead('lead-1', 'exporter')
  lead('lead-2', 'store')
  lead('lead-3', 'store')
  const id = add(1)
  expect(await toBoth(id, over)).toEqual(states('sent', 'stopped'))
  return id
}

beforeEach(() => {
  slack.said = null
  tabs[TREES.exporter] = []
  tabs[TREES.store] = []
  capture.worktree = TREES.exporter
})

it('one press gives each lead the whole message and says whose part is whose; the card closes', async () => {
  lead('lead-1', 'exporter')
  lead('lead-2', 'store')
  const id = add(1)
  expect(await toBoth(id, { note: 'today please' })).toMatchObject({ state: 'sent' })
  expect([...capture.sessions].sort()).toEqual(['lead-1', 'lead-2'])
  for (const [session, own, other] of [
    ['lead-1', 'exporter', 'store'],
    ['lead-2', 'store', 'exporter']
  ]) {
    const said = capture.committed[capture.sessions.indexOf(session)]
    expect(said).toContain('message 1')
    expect(said).toContain('today please')
    expect(said).toContain(`your part — ${own}; the rest went to ${other}`)
  }
  expect(actionOf(id)).toBe('sent')
  expect(db.intake.turns.any()).toBe(false)
})

const redraw = (id: string, card: HqIntake): void => {
  const { title, body, refId } = hqIntakeBellItem(card)
  commands.pulseSetInboxCard(id, { title, body: body ?? null, refId: refId ?? null })
}

it.each<[string, Partial<HqIntake>]>([
  ['the text', { text: 'a correction' }],
  ['a task past the cut of the text', { ownerTasks: ['a correction'] }]
])(
  'an edit of %s while the leads have it queued stays open once they take it',
  async (_name, edit) => {
    lead('lead-1', 'exporter')
    lead('lead-2', 'store')
    capture.sent = null
    capture.settlement = 'waiting'
    const id = add(1)
    await toBoth(id)
    redraw(id, { ...readHqIntake(itemOf(id).refId)!, ...edit })
    capture.settlement = 'accepted'
    expect(await partsOf(id)).toMatchObject({ state: 'sent', edited: true })
    expect(open()).toEqual([id])
    expect(readHqIntake(itemOf(id).refId)).toMatchObject(edit)
  }
)

it('a line taken off a sent burst is no edit: neither card can go out again', async () => {
  lead('lead-1', 'exporter')
  lead('lead-2', 'store')
  capture.sent = null
  capture.settlement = 'waiting'
  const id = add(1)
  const tail = add(2)
  const [head, own] = [id, tail].map((one) => readHqIntake(itemOf(one).refId)!)
  redraw(id, hqJoinDm([head, own]))
  await toBoth(id)
  redraw(id, head)
  redraw(tail, own)
  capture.settlement = 'accepted'
  expect(await partsOf(id)).toEqual({ state: 'sent', names: ['exporter', 'store'] })
  expect(await partsOf(tail)).toEqual({ state: 'sent', names: ['exporter', 'store'] })
  expect(open()).toEqual([])
  expect(capture.sessions).toHaveLength(2)
})

it('a press for a project the card is not out to says so and sends nothing', async () => {
  const id = await oneStops()
  expect(await toBoth(id, { lead: 'lead-2' }, ['store', 'other'])).toMatchObject({
    state: 'refused',
    error: expect.stringMatching(/^Another press chose: exporter, store\./)
  })
  expect(capture.sessions).toEqual(['lead-1'])
  expect(await partsOf(id)).toEqual(states('sent', 'stopped'))
})

it('two presses at once send each part once', async () => {
  lead('lead-1', 'exporter')
  lead('lead-2', 'store')
  const id = add(1)
  await Promise.all([toBoth(id), toBoth(id)])
  expect([...capture.sessions].sort()).toEqual(['lead-1', 'lead-2'])
  expect(actionOf(id)).toBe('sent')
})

it('a part that stopped keeps the card open and is the only one a repeat sends, with the first words', async () => {
  const id = await oneStops({ note: 'today please' })
  expect(open()).toEqual([id])
  expect(badge(id)).toBe(true)
  expect(await toBoth(id, { lead: 'lead-3' })).toMatchObject({ state: 'sent' })
  expect(capture.sessions).toEqual(['lead-1', 'lead-3'])
  expect(capture.committed[1]).toContain('today please')
  expect(actionOf(id)).toBe('sent')
})

it('a restart between the parts forgets nothing', async () => {
  const id = await oneStops()
  restart()
  expect(await partsOf(id)).toEqual(states('sent', 'stopped'))
  expect(await toBoth(id, { lead: 'lead-2' }, ['store'])).toMatchObject({ state: 'sent' })
  expect(capture.sessions).toEqual(['lead-1', 'lead-2'])
})

it('every older way to send the card finds it taken while a part is out', async () => {
  const id = await oneStops()
  const item = itemOf(id)
  await send(item, 'c1')
  await send(item, 'c1', { check: true })
  await call('hqIntake:sendToProject', 'store', { ...chosenOf(item), lead: 'lead-2' })
  await call('hqIntake:sendToProject', 'store', { ...chosenOf(item), check: true })
  await call('hqIntake:prepareStart', TREES.store, 'message 1', chosenOf(item))
  expect(capture.sessions).toEqual(['lead-1'])
  expect(await partsOf(id)).toEqual(states('sent', 'stopped'))
})

it('a part a busy lead has queued waits through a restart and is only asked about', async () => {
  lead('lead-1', 'exporter')
  lead('lead-2', 'store')
  capture.sent = null
  capture.settlement = 'waiting'
  const id = add(1)
  expect(await toBoth(id)).toEqual(states('waiting', 'waiting'))
  restart()
  expect(await toBoth(id)).toEqual(states('waiting', 'waiting'))
  expect(open()).toEqual([id])
  capture.settlement = 'accepted'
  expect(await partsOf(id)).toMatchObject({ state: 'sent' })
  expect(capture.sessions).toHaveLength(2)
  expect(actionOf(id)).toBe('sent')
  // Another window, or a poll that comes after the card has closed, hears the same.
  expect(await partsOf(id)).toMatchObject({ state: 'sent' })
})

it('a part its lead gave back may go again', async () => {
  lead('lead-1', 'exporter')
  lead('lead-2', 'store')
  capture.sent = null
  capture.settlement = 'waiting'
  const id = add(1)
  await toBoth(id)
  capture.settlement = 'returned'
  expect(await partsOf(id)).toEqual(states('stopped', 'stopped'))
  capture.sent = 'accepted'
  expect(await toBoth(id)).toMatchObject({ state: 'sent' })
  expect(capture.sessions).toHaveLength(4)
})

it('a project that cannot take the card stops the press before anything goes', async () => {
  lead('lead-1', 'exporter')
  repo2.connectionId = 'ssh'
  const id = add(1)
  expect(await toBoth(id)).toMatchObject({
    state: 'refused',
    error: expect.stringContaining('store')
  })
  expect(await toBoth(id, {}, ['exporter'])).toMatchObject({ state: 'refused' })
  expect(await toBoth(id, {}, ['exporter', 'EXPORTER'])).toMatchObject({ state: 'refused' })
  expect(capture.sessions).toEqual([])
  expect(await partsOf(id)).toBeNull()
  expect(badge(id)).toBe(false)
})

it('a part left out closes the card its other project has', async () => {
  const id = await oneStops()
  expect(await leave(id, 'exporter')).toEqual(states('sent', 'stopped'))
  expect(await leave(id, 'store')).toMatchObject({ state: 'sent' })
  expect(actionOf(id)).toBe('sent')
  expect(capture.sessions).toEqual(['lead-1'])
})

it('a card with every part left out is an ordinary card again', async () => {
  for (const [n, project] of ['exporter', 'exporter', 'store', 'store'].entries()) {
    lead(`lead-${n}`, project as keyof typeof TREES)
  }
  const id = add(1)
  expect(await toBoth(id)).toEqual(states('stopped', 'stopped'))
  await leave(id, 'exporter')
  expect(await leave(id, 'store')).toBeNull()
  expect(badge(id)).toBe(false)
  await send(itemOf(id), 'c1')
  expect(capture.sessions).toEqual(['c1'])
})

it('Skip leaves nothing behind', async () => {
  const id = await oneStops()
  await close(itemOf(id), 'skipped')
  expect(actionOf(id)).toBe('skipped')
  expect(db.intake.turns.any()).toBe(false)
  expect(capture.sessions).toEqual(['lead-1'])
})

it('a line that joined the card after the press stays for its own send', async () => {
  const id = await oneStops()
  const first = readHqIntake(itemOf(id).refId)!
  const second = readHqIntake(itemOf(add(2)).refId)!
  const grown = hqIntakeBellItem(hqJoinDm([first, second]))
  commands.pulseSetInboxCard(id, {
    title: grown.title,
    body: grown.body ?? null,
    refId: grown.refId ?? null
  })
  expect(await partsOf(id)).toEqual(states('sent', 'stopped'))
  await toBoth(id, { lead: 'lead-2' })
  expect(capture.sessions).toEqual(['lead-1', 'lead-2'])
  expect(capture.committed[1]).toContain('message 1')
  expect(capture.committed[1]).not.toContain('message 2')
  const left = db.listInbox().map((row) => readHqIntake(row.refId)!.text)
  expect(left).toEqual(['message 2'])
})

it('a retry brings the thread as it was at the first press', async () => {
  slack.said = 'the first answer'
  const id = await oneStops()
  slack.said = 'a later answer'
  restart()
  await toBoth(id, { lead: 'lead-2' })
  expect(capture.committed).toHaveLength(2)
  for (const said of capture.committed) {
    expect(said).toContain('the first answer')
    expect(said).not.toContain('a later answer')
  }
})

it.each([true, false])(
  'a conversation refreshed while a part is out keeps the card he pressed; the reply waits for its own (seen: %s)',
  async (knows) => {
    lead('lead-1', 'exporter')
    lead('lead-2', 'store')
    lead('lead-3', 'store')
    const id = add(1, { conversationId: 'talk', lastTs: '1800000001.000100' })
    const pressed = readHqIntake(itemOf(id).refId)!
    expect(await toBoth(id)).toEqual(states('sent', 'stopped'))
    const grown = { ...pressed, lastTs: '1800000009.000100', text: 'message 1\nand one more' }
    const { dedupeKey, ...input } = hqIntakeBellItem(grown)
    const refresh = () =>
      db.syncInboxKind(
        HQ_INTAKE_KIND,
        [{ ...input, dedupeKey: dedupeKey!, kind: HQ_INTAKE_KIND }],
        knows ? new Map(db.listInbox().map((row) => [row.dedupeKey!, row.refId])) : undefined
      )
    refresh()
    expect(open()).toEqual([id])
    expect(await partsOf(id)).toEqual(states('sent', 'stopped'))
    db.syncInboxKind(HQ_INTAKE_KIND, [])
    expect(open()).toEqual([id])
    expect(await toBoth(id, { lead: 'lead-2' })).toMatchObject({ state: 'sent' })
    expect(capture.sessions).toEqual(['lead-1', 'lead-2'])
    expect(capture.committed[1]).not.toContain('one more')
    refresh()
    expect(db.listInbox().map((row) => readHqIntake(row.refId)!.text)).toEqual([grown.text])
  }
)

it.each([true, false])(
  'an edit after the press: the retry brings the first words, then the card stays open with the correction (seen: %s)',
  async (knows) => {
    const id = await oneStops()
    const edited = { ...readHqIntake(itemOf(id).refId)!, text: 'a correction' }
    const { dedupeKey, ...input } = hqIntakeBellItem(edited)
    db.syncInboxKind(
      HQ_INTAKE_KIND,
      [{ ...input, dedupeKey: dedupeKey!, replaces: dedupeKey!, kind: HQ_INTAKE_KIND }],
      knows ? new Map(db.listInbox().map((row) => [row.dedupeKey!, row.refId])) : undefined
    )
    expect(readHqIntake(itemOf(id).refId)!.text).toBe('a correction')
    expect(await partsOf(id)).toEqual(states('sent', 'stopped'))
    expect(await toBoth(id, { lead: 'lead-2' })).toEqual({
      state: 'sent',
      names: ['exporter', 'store'],
      edited: true
    })
    expect(open()).toEqual([id])
    expect(badge(id)).toBe(false)
    expect(await partsOf(id)).toBeNull()
    expect(db.intake.turns.any()).toBe(false)
    expect(capture.sessions).toEqual(['lead-1', 'lead-2'])
    expect(capture.committed[1]).toContain('message 1')
    expect(capture.committed[1]).not.toContain('a correction')
  }
)

it('one project goes as it always did: no mark, no part on record', async () => {
  lead('lead-1', 'exporter')
  const id = add(1)
  expect(
    await call('hqIntake:sendToProject', 'exporter', { ...chosenOf(itemOf(id)), note: 'today' })
  ).toEqual({ state: 'sent', project: 'exporter', sessionId: 'lead-1', started: false })
  expect(capture.committed).toHaveLength(1)
  expect(capture.committed[0]).toContain("The user's note: today\n")
  expect(capture.committed[0]).not.toContain('your part')
  expect(actionOf(id)).toBe('sent')
})
