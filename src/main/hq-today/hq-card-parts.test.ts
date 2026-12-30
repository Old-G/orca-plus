import { createHash } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  add,
  actionOf,
  call,
  chosenOf,
  close,
  commands,
  db,
  oge,
  open,
  repo2,
  restart,
  send,
  shown,
  tabs
} from './oge-actions.test-fixture'
import { hqJoinDm } from '../../shared/hq-dm-burst'
import { ledgerVersion } from '../../shared/hq-ledger-version'
import { HQ_INTAKE_KIND, hqIntakeBellItem, readHqIntake } from '../../shared/hq-slack-intake'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { PulseCore } from '../orca-plus/pulse/pulse-core'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { HQ_CARD_PARTS_METHODS } from '../runtime/rpc/methods/hq-card-parts'
import { PULSE_METHODS } from '../runtime/rpc/methods/pulse'
import type { DeviceEntry } from '../runtime/rpc/server/pairing/device-entry'
import { pairedThroughComputer } from '../runtime/rpc/server/pairing/paired-device-typist'
import { provideHqCardParts } from './hq-card-to-project-registry'
import { capture } from './hq-legacy-route-host.test-fixture'
import type * as HqIntakeThread from './hq-intake-thread'
import { noClientBrowserPages } from '../runtime/rpc/testing/no-client-browser-pages.test-fixtures'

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
    expect(said).toContain(`your part — ${own}; the owner also chose ${other}, not confirmed yet`)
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

it.each(['first', 'second'])(
  'a line cut from a queued part stops that part, whichever of its cards asks: the %s',
  async (asks) => {
    lead('lead-1', 'exporter')
    lead('lead-2', 'store')
    capture.sent = null
    capture.settlement = 'waiting'
    const id = add(1, { text: 'please rotate the staging key today' })
    const tail = add(2, { text: 'and send Acme the new invoice please' })
    const [head, own] = [id, tail].map((one) => readHqIntake(itemOf(one).refId)!)
    redraw(id, hqJoinDm([head, own]))
    expect(await toBoth(id)).toEqual(states('waiting', 'waiting'))
    redraw(id, head)
    redraw(tail, own)
    capture.settlement = 'accepted'
    capture.drainedText = head.text
    try {
      const stopped = {
        state: 'parts',
        parts: expect.arrayContaining([
          expect.objectContaining({
            state: 'stopped',
            error: expect.stringContaining('without every line')
          })
        ])
      }
      const order = asks === 'first' ? [id, tail] : [tail, id]
      for (const one of order) {
        expect(await partsOf(one)).toMatchObject(stopped)
      }
    } finally {
      capture.drainedText = null
    }
    expect(open().sort()).toEqual([id, tail].sort())
  }
)

it.each<[string, (sent: string) => string, string, Partial<HqIntake>?]>([
  ['only its note changed', (sent) => sent.replace('today please', 'tomorrow'), 'sent'],
  [
    'the note changed and the short line went',
    (sent) => sent.replace('today please', 'by Friday').replace('\nby Friday\n"""', '\n"""'),
    'parts'
  ],
  [
    'the line naming a file sent without words went',
    (sent) => sent.replace('\nFiles: invoice.pdf\n', '\n'),
    'parts',
    { text: '', files: ['invoice.pdf'] }
  ]
])(
  'a queued part with a short line, when %s, is told by the words it was sent with',
  async (_what, edit, state, last = { text: 'by Friday' }) => {
    lead('lead-1', 'exporter')
    lead('lead-2', 'store')
    capture.sent = null
    capture.settlement = 'waiting'
    const id = add(1, { text: 'please rotate the staging key' })
    const own = { ...readHqIntake(itemOf(id).refId)!, ts: '1800000002.000100', permalink: null }
    redraw(id, hqJoinDm([readHqIntake(itemOf(id).refId)!, { ...own, ...last }]))
    expect(await toBoth(id, { note: 'today please' })).toEqual(states('waiting', 'waiting'))
    const sent = capture.committed.at(-1)!
    expect(edit(sent)).not.toBe(sent)
    capture.settlement = 'accepted'
    capture.drainedText = edit(sent)
    try {
      expect(await partsOf(id)).toMatchObject({ state })
    } finally {
      capture.drainedText = null
    }
  }
)

/** One card queued with two busy leads, who then take the copy as `edit` left it. */
const takenAs = async (over: Partial<HqIntake>, edit: (sent: string) => string, more?: object) => {
  lead('lead-1', 'exporter')
  lead('lead-2', 'store')
  capture.sent = null
  capture.settlement = 'waiting'
  const id = add(1)
  const card = { ...readHqIntake(itemOf(id).refId)!, ...over }
  const next = { ...card, ts: '1800000002.000100', permalink: null, links: [], files: [] }
  redraw(id, more ? hqJoinDm([card, { ...next, ...more }]) : card)
  expect(await toBoth(id, { note: 'today please' })).toEqual(states('waiting', 'waiting'))
  const sent = capture.committed.at(-1)!
  capture.settlement = 'accepted'
  capture.drainedText = edit(sent)
  try {
    return { id, sent, now: await partsOf(id) }
  } finally {
    capture.drainedText = null
  }
}
const SOURCE: Partial<HqIntake> = {
  text: 'please rotate the staging key today\nand tell Ann once it is done',
  links: ['https://example.com/runbook'],
  files: ['keys.pdf']
}
const cut = (line: string) => (sent: string) => sent.replace(`\n${line}\n`, '\n')

it.each(['and tell Ann once it is done', 'Links: https://example.com/runbook', 'Files: keys.pdf'])(
  'a part with a line cut from it stays on the card',
  async (line) => {
    const { id, sent, now } = await takenAs(SOURCE, cut(line))
    expect(sent).toContain(`\n${line}\n`)
    expect(now).toMatchObject({
      state: 'parts',
      parts: expect.arrayContaining([
        expect.objectContaining({
          state: 'stopped',
          error: expect.stringContaining('without every line')
        })
      ])
    })
    expect(open()).toEqual([id])
  }
)

it('a folded part without its «Files:» line stays on the card, though every message is in it', async () => {
  const more = { text: 'and send Acme the new invoice please', files: ['invoice.pdf'] }
  const { id, sent, now } = await takenAs(SOURCE, cut('Files: keys.pdf, invoice.pdf'), more)
  expect(sent).toContain('\nFiles: keys.pdf, invoice.pdf\n')
  expect(now).toMatchObject({ state: 'parts' })
  expect(open()).toEqual([id])
})

it('a line of the message moved up into the note does not stand for the one cut below', async () => {
  const line = 'and tell Ann once it is done'
  const { now } = await takenAs(SOURCE, (sent) => cut(line)(sent).replace('today please', line))
  expect(now).toMatchObject({ state: 'parts' })
})

it.each<[string, (sent: string) => string]>([
  ['nothing', (sent) => sent],
  ['the note', (sent) => sent.replace('today please', 'tomorrow\nor by Friday')],
  ['the whole note taken out', (sent) => sent.replace(/The user's note: today please\n.*\n/, '')],
  ['all above the message taken out', (sent) => sent.slice(sent.indexOf('From: '))],
  ['the closing advice', (sent) => sent.replace(/\nRead what it brings[^]*$/, '\nBe brief.')]
])('a part whose edit left the message whole is sent: %s', async (what, edit) => {
  const { id, sent, now } = await takenAs(SOURCE, edit)
  expect(edit(sent) === sent).toBe(what === 'nothing')
  expect(now).toMatchObject({ state: 'sent' })
  expect(actionOf(id)).toBe('sent')
})

it('an edit of a conversation shows on its card while its parts are out', async () => {
  lead('lead-1', 'exporter')
  lead('lead-2', 'store')
  capture.sent = null
  capture.settlement = 'waiting'
  const id = add(1, { conversationId: 'talk', lastTs: '1800000001.000100' })
  expect(await toBoth(id)).toEqual(states('waiting', 'waiting'))
  const edited = { ...readHqIntake(itemOf(id).refId)!, text: 'a correction' }
  const { dedupeKey, ...input } = hqIntakeBellItem(edited)
  db.syncInboxKind(HQ_INTAKE_KIND, [{ ...input, dedupeKey: dedupeKey!, kind: HQ_INTAKE_KIND }])
  expect(open()).toEqual([id])
  expect(readHqIntake(itemOf(id).refId)!.text).toBe('a correction')
  expect(await partsOf(id)).toEqual(states('waiting', 'waiting'))
  await send(itemOf(id), 'c1')
  expect(capture.sessions).toHaveLength(2)
  capture.settlement = 'accepted'
  expect(await partsOf(id)).toMatchObject({ state: 'sent', edited: true })
  expect(open()).toEqual([id])
  expect(db.intake.turns.any()).toBe(false)
  expect(await partsOf(id)).toBeNull()
})

it.each(['now', 'before its key changed'])(
  'a conversation sent to two projects %s finds its parts: nothing goes twice',
  async (sentWhen) => {
    lead('lead-1', 'exporter')
    lead('lead-2', 'store')
    capture.sent = null
    capture.settlement = 'waiting'
    const id = add(1, { conversationId: 'talk', lastTs: '1800000001.000100' })
    await toBoth(id)
    if (sentWhen !== 'now') {
      const hash = (value: string) => createHash('sha256').update(value).digest('hex')
      const whole = hash(ledgerVersion(readHqIntake(itemOf(id).refId)!))
      const [exporter, store] = BOTH.map((slug) => hash(JSON.stringify([whole, slug])))
      const { db: rows } = Reflect.get(db, 'core') as PulseCore
      const rekeyed = rows
        .prepare(
          `UPDATE hq_intake_turns SET event = CASE WHEN operation LIKE 'split-%' THEN ? WHEN chat = 'lead-1' THEN ? ELSE ? END`
        )
        .run(whole, exporter, store)
      expect(rekeyed.changes).toBe(3)
    }
    expect(await toBoth(id)).toEqual(states('waiting', 'waiting'))
    await send(itemOf(id), 'c1')
    expect(capture.sessions).toHaveLength(2)
    capture.settlement = 'accepted'
    expect(await partsOf(id)).toMatchObject({ state: 'sent' })
    expect(open()).toEqual([])
    if (sentWhen === 'now') {
      expect(db.intake.turns.any()).toBe(false)
    }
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

const phoneCaller: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone' }
type Transport = {
  caller?: RpcCallerIdentity
  clientKind?: 'mobile' | 'runtime'
  pairedThroughComputer?: boolean
  pressedPhone?: { deviceId: string; pairedAt: number; stillPaired: () => boolean }
}
const HIS_PHONE: Transport = {
  caller: phoneCaller,
  clientKind: 'mobile',
  pairedThroughComputer: false,
  pressedPhone: { deviceId: 'phone', pairedAt: 1, stillPaired: () => true }
}
/** `claims`: who the device and this host are signed in as; null while that is unknown. */
const rpc = async (
  method: string,
  params: object,
  from: Transport = HIS_PHONE,
  claims: { device: string | null; host: string | null } = { device: null, host: 'ann' }
) => {
  const runtime = Object.assign(Object.create(commands), {
    parts: {
      bots: { getConnectorCloud: () => ({ signedInAccount: () => claims.host }) },
      host: {
        getRuntimeId: () => 'runtime-test',
        pairedDeviceAccount: () =>
          claims.device ? { id: claims.device, name: claims.device } : null
      },
      browser: noClientBrowserPages
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pulse commands and the two accounts are all these handlers read.
  }) as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...HQ_CARD_PARTS_METHODS, ...PULSE_METHODS]
  })
  const response = await dispatcher.dispatch({ id: '1', authToken: '', method, params }, from)
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result
}

it('the phone sees who has the card, sends again only to the one without, and leaves one out', async () => {
  const id = await oneStops()
  const chosen = chosenOf(itemOf(id))
  expect(await rpc('hq.cardParts', chosen)).toEqual(states('sent', 'stopped'))
  expect(
    await rpc('hq.sendCardToProjects', { slugs: ['store'], lead: 'lead-3', ...chosen })
  ).toMatchObject({ state: 'sent' })
  expect(capture.sessions).toEqual(['lead-1', 'lead-3'])
  expect(actionOf(id)).toBe('sent')

  const plain = add(2)
  expect(await rpc('hq.cardParts', chosenOf(itemOf(plain)))).toBeNull()
  expect(await toBoth(plain)).toEqual(states('sent', 'stopped'))
  expect(
    await rpc('hq.leaveCardPart', { slug: 'store', ...chosenOf(itemOf(plain)) })
  ).toMatchObject({ state: 'sent', names: ['exporter'] })
  expect(actionOf(plain)).toBe('sent')
})

it.each<[string, Transport, { device: string | null; host: string | null }]>([
  ['the CLI', { caller: { kind: 'local-cli' } }, { device: null, host: 'ann' }],
  [
    'an agent on his phone',
    { ...HIS_PHONE, caller: { kind: 'paired-device', deviceId: 'phone', agent: true } },
    { device: 'ann', host: 'ann' }
  ],
  [
    'a phone behind a computer that says it is his',
    { ...HIS_PHONE, pairedThroughComputer: true },
    { device: 'ann', host: 'ann' }
  ],
  [
    'a phone nobody says how it was paired',
    { ...HIS_PHONE, pairedThroughComputer: undefined },
    { device: 'ann', host: 'ann' }
  ],
  [
    'a paired computer that says it is his',
    { ...HIS_PHONE, clientKind: 'runtime' },
    { device: 'ann', host: 'ann' }
  ],
  [
    'a phone behind a computer that is offline',
    { ...HIS_PHONE, pairedThroughComputer: true },
    { device: null, host: 'ann' }
  ],
  [
    'a phone behind a computer while this one is signed out',
    { ...HIS_PHONE, pairedThroughComputer: true },
    { device: 'ann', host: null }
  ],
  [
    'a paired computer that is signed out',
    { ...HIS_PHONE, clientKind: 'runtime' },
    { device: null, host: 'ann' }
  ]
])('%s neither reads the parts nor moves them', async (_name, from, claims) => {
  const id = await oneStops()
  const chosen = chosenOf(itemOf(id))
  for (const [method, params] of [
    ['hq.sendCardToProjects', { slugs: ['store'], lead: 'lead-2' }],
    ['hq.cardParts', {}],
    ['hq.leaveCardPart', { slug: 'store' }]
  ] as const) {
    await expect(rpc(method, { ...params, ...chosen }, from, claims), method).rejects.toThrow(
      'Only the owner'
    )
  }
  expect(capture.sessions).toEqual(['lead-1'])
  expect(await partsOf(id)).toEqual(states('sent', 'stopped'))
})

it('before HQ+ is up nothing goes', async () => {
  const chosen = chosenOf(itemOf(await oneStops()))
  provideHqCardParts(null)
  await expect(rpc('hq.sendCardToProjects', { slugs: ['store'], ...chosen })).rejects.toThrow(
    'nothing was sent'
  )
})

it('Done from the phone is refused while a lead has a part queued: who has the card stays on record', async () => {
  lead('lead-1', 'exporter')
  lead('lead-2', 'store')
  capture.sent = null
  capture.settlement = 'waiting'
  const id = add(1)
  await toBoth(id)
  const { refId } = itemOf(id)
  const done = () => rpc('pulse.markInboxDone', { id, action: 'done', confirmedRef: refId })
  await expect(done()).rejects.toThrow('on its way')
  expect(open()).toEqual([id])
  expect(await partsOf(id)).toEqual(states('waiting', 'waiting'))
  capture.settlement = 'returned'
  expect(await partsOf(id)).toEqual(states('stopped', 'stopped'))
  await done()
  expect(open()).toEqual([])
})

const queued = async (id: string) => {
  lead('lead-1', 'exporter')
  lead('lead-2', 'store')
  capture.sent = null
  capture.settlement = 'waiting'
  expect(await toBoth(id)).toEqual(states('waiting', 'waiting'))
}

it.each(['skipped', 'ok', 'sent', 'cancelled'])(
  '«%s» in the window is refused while a lead has a part queued, before anything is written',
  async (action) => {
    const id = add(1)
    await queued(id)
    const outcome = vi.spyOn(commands.pulseRouter(), 'logOutcome')
    const bound = vi.spyOn(commands, 'pulseSetConversationChat')
    await expect(close(itemOf(id), action, 'c1')).rejects.toThrow('on its way')
    expect(outcome).not.toHaveBeenCalled()
    expect(bound).not.toHaveBeenCalled()
    expect(open()).toEqual([id])
    expect(await partsOf(id)).toEqual(states('waiting', 'waiting'))

    capture.settlement = 'returned'
    expect(await partsOf(id)).toEqual(states('stopped', 'stopped'))
    await close(itemOf(id), 'skipped')
    expect(actionOf(id)).toBe('skipped')
    expect(db.intake.turns.any()).toBe(false)
  }
)

it('no other way to close a card passes a queued part, and one nobody pressed waits quietly', async () => {
  const id = add(1)
  await queued(id)
  const { refId } = itemOf(id)
  expect(() => commands.pulseMarkSeenInboxDone(id, 'done', refId)).toThrow('on its way')
  expect(() => commands.pulseMarkInboxDone(id, 'skipped')).toThrow('on its way')
  expect(() => db.markInboxDone(id)).toThrow('on its way')
  commands.pulseSettleInboxCard(id, 'router-sent')
  expect(open()).toEqual([id])
  expect(await partsOf(id)).toEqual(states('waiting', 'waiting'))
  capture.settlement = 'returned'
  await partsOf(id)
  commands.pulseSettleInboxCard(id, 'router-sent')
  expect(actionOf(id)).toBe('router-sent')
})

it('a folded card with a part of any line queued keeps every line open', async () => {
  const ids = [add(1), add(2)]
  await queued(ids[1])
  await oge(ids)
  const card = await shown()
  expect(ids).toContain(card.id)
  await expect(close(card, 'skipped')).rejects.toThrow('on its way')
  expect(() => commands.pulseMarkSeenInboxDone(card.id, 'done', card.refId)).toThrow('on its way')
  expect(open().sort()).toEqual([...ids].sort())
  expect(await partsOf(ids[1])).toEqual(states('waiting', 'waiting'))
})

it('a phone is known to be behind a computer however it was paired there', () => {
  const row = (deviceId: string, more: Partial<DeviceEntry> = {}): DeviceEntry => ({
    deviceId,
    name: deviceId,
    scope: 'mobile',
    pairedAt: 1,
    lastSeenAt: 1,
    ...more
  })
  const rows = [
    row('relayed', { parentDeviceId: 'mac' }),
    row('ticket', { createdByDeviceId: 'mac' }),
    // Once it has a key of its own, only `forkedFrom` leads to the computer.
    row('scanned', { forkedFrom: 'ticket' }),
    row('qr-ticket'),
    row('qr', { forkedFrom: 'qr-ticket' })
  ]
  const of = (id: string) => rows.find((one) => one.deviceId === id) ?? null
  expect(rows.filter((one) => pairedThroughComputer(one, of)).map((one) => one.deviceId)).toEqual([
    'relayed',
    'ticket',
    'scanned'
  ])
})
