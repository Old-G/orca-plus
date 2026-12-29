import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { add, call, chosenOf, commands, db, open, send, tabs } from './oge-actions.test-fixture'
import type { HqProjectSelection } from '../../shared/hq-send-to-project'
import {
  sendConditionOf,
  setSendCondition
} from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-condition'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { HQ_CARD_PARTS_METHODS } from '../runtime/rpc/methods/hq-card-parts'
import { HQ_CARD_TO_PROJECT_METHODS } from '../runtime/rpc/methods/hq-card-to-project'
import { noClientBrowserPages } from '../runtime/rpc/testing/no-client-browser-pages.test-fixtures'
import { provideHqCardParts, provideHqCardToProject } from './hq-card-to-project-registry'
import { capture } from './hq-legacy-route-host.test-fixture'
import { restoreTurns } from './hq-send-presses'

// Custom build (hq-phone-press): a card sent from a phone must not reach a project's lead once that phone is
// unpaired, unless the owner pressed the very same thing elsewhere too.

vi.mock('../slack/slack-reader', () => ({
  withSlackReader: async () => {
    throw new Error('Slack is not reachable')
  }
}))
vi.mock('../hq-project-pages/hq-project-pages', () => ({
  listHqProjectPages: async () => [
    { repoId: 'repo', slug: 'exporter' },
    { repoId: 'repo2', slug: 'store' }
  ]
}))

type Over = Partial<HqProjectSelection>

const TREES = { exporter: 'repo::/repo', store: 'repo2::/repo2' }
const BOTH = ['exporter', 'store']
let paired = true
let sentBefore = 0

const itemOf = (id: string) => db.getInboxItem(id)!
const picked = (id: string, over: Over = {}) => ({ ...chosenOf(itemOf(id)), ...over })
const mac = (id: string, over?: Over) =>
  call('hqIntake:sendToProject', 'exporter', picked(id, over))
const macBoth = (id: string, over?: Over) => call('hqIntake:sendToProjects', BOTH, picked(id, over))
const rpc = async (method: string, params: unknown) => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pulse commands are all these handlers read of the runtime.
  const runtime = Object.assign(Object.create(commands), {
    parts: { host: { getRuntimeId: () => 'runtime-test' }, browser: noClientBrowserPages }
  }) as unknown as OrcaRuntimeService
  const methods = [...HQ_CARD_TO_PROJECT_METHODS, ...HQ_CARD_PARTS_METHODS]
  const response = await new RpcDispatcher({ runtime, methods }).dispatch(
    { id: '1', authToken: '', method, params },
    {
      caller: { kind: 'paired-device', deviceId: 'phone' },
      clientKind: 'mobile',
      pairedThroughComputer: false,
      pressedPhone: { deviceId: 'phone', pairedAt: 1, stillPaired: () => paired }
    }
  )
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result
}
const phone = (id: string) => rpc('hq.sendCardToProject', { slug: 'exporter', ...picked(id) })
const phoneBoth = (id: string) => rpc('hq.sendCardToProjects', { slugs: BOTH, ...picked(id) })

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
  tabs[worktreeId] = [{ id: `tab-${sessionId}`, contentType: 'agent-session', entityId: sessionId }]
}
const gate = () => {
  let release!: () => void
  capture.launchGate = new Promise((resolve) => (release = resolve))
  return release
}
const busyLeads = () => {
  lead('lead-1', 'exporter')
  lead('lead-2', 'store')
  capture.sent = null
  capture.settlement = 'waiting'
}
/** What each chat asks as it takes the queued card. */
const letThrough = () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read asks the journal for a queued card only.
  const journal = { queuedMessages: { get: async () => null } } as unknown as Parameters<
    typeof sendConditionOf
  >[0]
  const sent = capture.operations.slice(sentBefore)
  return Promise.all(sent.map(async (one) => (await sendConditionOf(journal, one))()))
}
const unpairedStop = expect.stringContaining('no longer paired')

beforeEach(() => {
  paired = true
  sentBefore = capture.operations.length
  tabs[TREES.exporter] = []
  tabs[TREES.store] = []
  capture.worktree = TREES.exporter
  capture.checkpoint = (phase) => {
    if (phase === 'launch') {
      commands.pulseChats().setRole({ sessionId: 'new', role: 'lead', at: 1 })
    }
  }
})
afterEach(() => {
  provideHqCardToProject(null)
  provideHqCardParts(null)
})

it.each<{ also: string; press: Over | null; goes: boolean }>([
  { also: 'nothing', press: null, goes: false },
  { also: 'the same', press: {}, goes: true },
  { also: 'other words', press: { note: 'today' }, goes: false },
  { also: 'a check', press: { check: true }, goes: false }
])('unpaired while the lead opens, the Mac pressed $also', async ({ press, goes }) => {
  const release = gate()
  const id = add(1)
  const answer = phone(id)
  await vi.waitFor(() => expect(capture.launched).toHaveLength(1))
  const also = press && mac(id, press)
  paired = false
  release()
  expect(await answer).toMatchObject(
    goes
      ? { state: 'sent', sessionId: 'new' }
      : { state: 'refused', reason: 'phone-unpaired', error: unpairedStop }
  )
  await also
  expect(capture.sessions).toEqual(goes ? ['new'] : [])
  expect(open()).toEqual(goes ? [] : [id])
})

it('a queued card goes to the chat of a phone still paired and closes', async () => {
  busyLeads()
  const id = add(1)
  expect(await phone(id)).toMatchObject({ state: 'waiting' })
  expect(await letThrough()).toEqual([true])
  capture.settlement = 'accepted'
  expect(await mac(id, { check: true })).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(open()).toEqual([])
})

it('a queued card of an unpaired phone stays open with the reason; the next press sends it', async () => {
  busyLeads()
  const id = add(1)
  await phone(id)
  paired = false
  expect(await letThrough()).toEqual([false])
  capture.settlement = 'returned'
  expect(await mac(id, { check: true })).toMatchObject({
    state: 'refused',
    reason: 'phone-unpaired',
    error: unpairedStop
  })
  expect(open()).toEqual([id])
  capture.sent = 'accepted'
  expect(await mac(id)).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
})

it('«Check status» on the Mac names the unpaired phone', async () => {
  busyLeads()
  const id = add(1)
  await phone(id)
  paired = false
  capture.settlement = 'returned'
  expect(await send(itemOf(id), 'check', { check: true })).toMatchObject({
    ok: false,
    intakeStatus: 'rejected',
    why: unpairedStop
  })
  expect(open()).toEqual([id])
})

it.each<{ press: Over; goes: boolean }>([
  { press: {}, goes: true },
  { press: { note: 'today' }, goes: false },
  { press: { check: true }, goes: false }
])('queued from a phone, then pressed on the Mac with $press', async ({ press, goes }) => {
  busyLeads()
  const id = add(1)
  await phone(id)
  expect(await mac(id, press)).toMatchObject({ state: 'waiting' })
  paired = false
  expect(await letThrough()).toEqual([goes])
})

it('a card sent from the Mac does not ask about a phone that pressed after it', async () => {
  busyLeads()
  const id = add(1)
  await mac(id)
  await phone(id)
  paired = false
  expect(await letThrough()).toEqual([true])
})

it.each([false, true])(
  'to two projects, unpaired while one lead opens, on the Mac too: %s',
  async (too) => {
    lead('lead-2', 'store')
    const release = gate()
    const id = add(1)
    const answer = phoneBoth(id)
    await vi.waitFor(() => {
      expect(capture.launched).toHaveLength(1)
      expect(capture.sessions).toEqual(['lead-2'])
    })
    const also = too && macBoth(id)
    paired = false
    release()
    expect(await answer).toMatchObject(
      too
        ? { state: 'sent' }
        : {
            parts: [
              { slug: 'exporter', state: 'stopped', error: unpairedStop },
              { slug: 'store', state: 'sent' }
            ]
          }
    )
    await also
    expect(capture.sessions).toEqual(too ? ['lead-2', 'new'] : ['lead-2'])
    expect(open()).toEqual(too ? [] : [id])
  }
)

it.each<{ press: Over | null; goes: boolean }>([
  { press: null, goes: false },
  { press: {}, goes: true },
  { press: { note: 'today' }, goes: false }
])('to two projects, queued from a phone, then on the Mac: $press', async ({ press, goes }) => {
  busyLeads()
  const id = add(1)
  await phoneBoth(id)
  await (press && macBoth(id, press))
  paired = false
  expect(await letThrough()).toEqual([goes, goes])
  if (!goes) {
    capture.settlement = 'returned'
    expect(await call('hqIntake:cardParts', picked(id))).toMatchObject({
      parts: BOTH.map((slug) => ({ slug, state: 'stopped', error: unpairedStop }))
    })
    expect(open()).toEqual([id])
  }
})

/** The conditions live in memory: a new run has only what the first one wrote down. */
const restart = (isPaired: () => boolean) => {
  capture.operations.slice(sentBefore).forEach((one) => setSendCondition(one, null))
  restoreTurns(commands.pulseIntake().turns, isPaired)
}

it.each<{ also: string; press: Over | null; goes: boolean }>([
  { also: 'nothing', press: null, goes: false },
  { also: 'the same', press: {}, goes: true },
  { also: 'other words', press: { note: 'today' }, goes: false }
])('queued from a phone, the Mac pressed $also, Orca+ restarted, unpaired', async (one) => {
  busyLeads()
  const id = add(1)
  await phone(id)
  await (one.press && mac(id, one.press))
  restart(() => paired)
  expect(await letThrough()).toEqual([true])
  paired = false
  expect(await letThrough()).toEqual([one.goes])
  if (!one.goes) {
    capture.settlement = 'returned'
    expect(await mac(id, { check: true })).toMatchObject({ reason: 'phone-unpaired' })
    expect(open()).toEqual([id])
    expect(commands.pulseIntake().turns.pressed()).toEqual([])
  }
})

it('after a restart the same press on the Mac carries the queued card', async () => {
  busyLeads()
  const id = add(1)
  await phone(id)
  restart(() => paired)
  await mac(id)
  restart(() => false)
  expect(await letThrough()).toEqual([true])
})
