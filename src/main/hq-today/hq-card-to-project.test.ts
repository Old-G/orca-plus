import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  add,
  actionOf,
  call,
  chosenOf,
  comment,
  commands,
  db,
  oge,
  open,
  repo,
  shown,
  tabs
} from './oge-actions.test-fixture'
import { readHqIntake, type HqIntakeSelection } from '../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../shared/pulse-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { HQ_CARD_TO_PROJECT_METHODS } from '../runtime/rpc/methods/hq-card-to-project'
import { provideHqCardToProject } from './hq-card-to-project'
import { capture } from './hq-legacy-route-host.test-fixture'

const slack = vi.hoisted(() => ({
  thread: null as null | { user: string | null; text: string; bot: boolean }[],
  reads: 0
}))
vi.mock('../slack/slack-reader', () => ({
  withSlackReader: async (run: (token: string, owner: string) => unknown) => {
    slack.reads += 1
    if (!slack.thread) {
      throw new Error('Slack is not reachable')
    }
    return run('token', 'OWNER')
  }
}))
vi.mock('../slack/slack-ledger-api', () => ({
  createSlackLedgerApi: () => ({ thread: async () => slack.thread })
}))
vi.mock('../hq-project-pages/hq-project-pages', () => ({
  listHqProjectPages: async () => [
    { repoId: 'repo', slug: 'exporter' },
    { repoId: 'repo', slug: 'store' }
  ]
}))

const TREE = 'repo::/repo'
const ROOT = '1700000000.000100'
const phoneCaller: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone' }
type Over = Partial<HqIntakeSelection>

const mac = (item: PulseInboxItem, over: Over = {}, slug = 'exporter') =>
  call('hqIntake:sendToProject', slug, { ...chosenOf(item), ...over })
const rpc = async (method: string, params: unknown, caller: RpcCallerIdentity = phoneCaller) => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pulse commands are all these handlers read of the runtime.
  const runtime = commands as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: HQ_CARD_TO_PROJECT_METHODS })
  const response = await dispatcher.dispatch({ id: '1', authToken: '', method, params }, { caller })
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result
}
const phone = (item: PulseInboxItem, over: Over = {}, slug = 'exporter') =>
  rpc('hq.sendCardToProject', { slug, ...chosenOf(item), ...over })
const states = (item: PulseInboxItem, slugs = ['exporter']) =>
  call('hqIntake:projectLeadStates', slugs, chosenOf(item))
const itemOf = (id: string) => db.getInboxItem(id)!
const session = (sessionId: string) =>
  db.noteSessions([
    {
      sessionId,
      address: null,
      agent: 'claude',
      worktreeId: TREE,
      workspace: 'work',
      project: 'exporter',
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      state: 'waiting',
      at: Date.now()
    }
  ])
const lead = (sessionId: string, known = true) => {
  commands.pulseChats().setRole({ sessionId, role: 'lead', at: 1 })
  if (known) {
    session(sessionId)
  }
  tabs[TREE] = [
    ...(tabs[TREE] ?? []),
    { id: `tab-${sessionId}`, contentType: 'agent-session', entityId: sessionId }
  ]
}
const under = (child: string, parent: string) =>
  commands.pulseChats().moveLead({
    chat: child,
    sessionId: child,
    fromLead: 'none',
    toLead: parent,
    toSessionId: parent,
    at: Date.now()
  })
/** Only the timers: the handlers' own promises run as they are. */
const holdTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
const gate = () => {
  let release!: () => void
  capture.launchGate = new Promise((resolve) => (release = resolve))
  return release
}

beforeEach(() => {
  slack.thread = null
  slack.reads = 0
  tabs[TREE] = []
  capture.worktree = TREE
  capture.checkpoint = (phase) => {
    if (phase === 'launch') {
      commands.pulseChats().setRole({ sessionId: 'new', role: 'lead', at: 1 })
    }
  }
})
afterEach(() => {
  vi.useRealTimers()
  provideHqCardToProject(null)
})

it('the lead gets the whole thread, the folded line from outside it and the note', async () => {
  lead('lead-1')
  slack.thread = [
    { user: 'OWNER', text: 'can the export run nightly?', bot: false },
    { user: null, text: 'task made https://acme.test/t/1', bot: true }
  ]
  await oge([add(1, { threadTs: ROOT }), add(2)])
  await mac(await shown(), { note: 'start today' })
  const [prompt] = capture.committed
  for (const words of [
    'You: can the export run nightly?',
    'Bot: task made',
    'message 2',
    'note: start today'
  ]) {
    expect(prompt).toContain(words)
  }
  expect(prompt).toContain('The thread, oldest first')
  expect(slack.reads).toBe(1)
})

it('without Slack the card goes with its own words, and edited words go instead of the thread', async () => {
  lead('lead-1')
  await mac(itemOf(add(1, { threadTs: ROOT })))
  expect(capture.committed[0]).toContain('message 1')
  slack.thread = [{ user: 'OWNER', text: 'said in Slack', bot: false }]
  await mac(itemOf(add(2, { threadTs: ROOT })), { text: 'only this' })
  expect(capture.committed[1]).toContain('only this')
  expect(capture.committed[1]).not.toContain('said in Slack')
})

it('the Mac and the phone at once open one chat, send once and get one answer', async () => {
  const item = itemOf(add(1))
  const [one, two] = await Promise.all([mac(item), phone(item, {}, 'store')])
  expect(one).toMatchObject({ state: 'sent', project: 'exporter', sessionId: 'new', started: true })
  expect(two).toEqual(one)
  expect(capture.launched).toHaveLength(1)
  expect(capture.sessions).toEqual(['new'])
})

it('a press repeated after the link was lost gets the first answer and sends nothing', async () => {
  lead('lead-1')
  const item = itemOf(add(1))
  const first = await phone(item)
  expect(first).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(await phone(item)).toEqual(first)
  expect(await mac(item, { check: true })).toEqual(first)
  expect(capture.sessions).toEqual(['lead-1'])
})

it('a lead that opens slowly is waited for, not refused, and a check brings the outcome', async () => {
  const release = gate()
  holdTimers()
  const id = add(1)
  const answer = phone(itemOf(id))
  await vi.advanceTimersByTimeAsync(12_000)
  expect(await answer).toMatchObject({ state: 'waiting', project: 'exporter' })
  const again = mac(itemOf(id))
  const check = phone(itemOf(id), { check: true })
  release()
  await vi.advanceTimersByTimeAsync(1)
  expect(await check).toMatchObject({ state: 'sent', sessionId: 'new' })
  expect(await again).toEqual(await check)
  expect(capture.launched).toHaveLength(1)
  expect(capture.sessions).toEqual(['new'])
  expect(actionOf(id)).toBe('sent')
})

it('a launch that failed in the background says why on a check, and the next press sends', async () => {
  const release = gate()
  capture.launchFails = true
  holdTimers()
  const item = itemOf(add(1))
  const answer = phone(item)
  await vi.advanceTimersByTimeAsync(12_000)
  expect(await answer).toMatchObject({ state: 'waiting' })
  release()
  await vi.advanceTimersByTimeAsync(1)
  expect(await phone(item, { check: true })).toMatchObject({ state: 'refused', reason: 'launch' })
  expect(capture.launched).toHaveLength(1)
  capture.launchFails = false
  expect(await phone(item)).toMatchObject({ state: 'sent', sessionId: 'new' })
  expect(capture.sessions).toEqual(['new'])
})

it('a check of a card with no send on record sends nothing', async () => {
  lead('lead-1')
  const id = add(1)
  expect(await phone(itemOf(id), { check: true })).toMatchObject({
    state: 'refused',
    reason: 'no-record'
  })
  expect(capture.committed).toEqual([])
  expect(open()).toEqual([id])
})

it('a lead whose tab is still opening is asked again until it is there', async () => {
  lead('lead-1', false)
  holdTimers()
  const item = itemOf(add(1))
  expect(await states(item)).toEqual([{ slug: 'exporter', state: 'opening' }])
  const answer = mac(item)
  await vi.advanceTimersByTimeAsync(3000)
  expect(capture.committed).toEqual([])
  session('lead-1')
  await vi.advanceTimersByTimeAsync(2000)
  expect(await answer).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(capture.launched).toEqual([])
})

it('a card that did not close after its chat took it is «partial», and the next press only closes it', async () => {
  lead('lead-1')
  const id = add(1, { venue: 'channel', directRequest: undefined })
  const closing = vi.spyOn(commands, 'pulseMarkInboxDone').mockImplementation(() => {
    throw new Error('database is busy')
  })
  expect(await mac(itemOf(id))).toMatchObject({
    state: 'partial',
    sessionId: 'lead-1',
    note: expect.stringContaining('stays open')
  })
  expect(open()).toEqual([id])
  closing.mockRestore()
  expect(await mac(itemOf(id))).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(capture.sessions).toEqual(['lead-1'])
  expect(open()).toEqual([])
})

it('a folded line that did not close is not sent again when it is pressed on its own', async () => {
  lead('lead-1')
  const [first, second] = [1, 2].map((n) => add(n, { venue: 'channel', directRequest: undefined }))
  await oge([first, second])
  const markDone = commands.pulseMarkInboxDone.bind(commands)
  const closing = vi.spyOn(commands, 'pulseMarkInboxDone').mockImplementation((id, action) => {
    if (id === second) {
      throw new Error('database is busy')
    }
    return markDone(id, action)
  })
  expect(await mac(await shown())).toMatchObject({ state: 'partial', sessionId: 'lead-1' })
  expect(open()).toEqual([second])
  closing.mockRestore()
  expect(await mac(itemOf(second))).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(capture.sessions).toEqual(['lead-1'])
  expect(open()).toEqual([])
})

it('the owner reaches a lead outside Auto mode', async () => {
  capture.mode = 'plan'
  lead('lead-1')
  expect(await phone(itemOf(add(1)))).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
})

it('of two leads the one the other reports to takes the card, and the hint names the same', async () => {
  lead('lead-1')
  lead('lead-2')
  const item = itemOf(add(1))
  expect(await states(item)).toMatchObject([{ state: 'blocked', reason: 'several-leads' }])
  under('lead-1', 'lead-2')
  expect(await states(item)).toEqual([{ slug: 'exporter', state: 'open', sessionId: 'lead-2' }])
  expect(await mac(item)).toMatchObject({ state: 'sent', sessionId: 'lead-2' })
  expect(capture.sessions).toEqual(['lead-2'])
})

it('the hint gives the reason the send would, and opens nothing', async () => {
  const item = itemOf(add(1))
  expect(
    await rpc('hq.projectLeadStates', { slugs: ['exporter', 'exporter'], ...chosenOf(item) })
  ).toEqual([{ slug: 'exporter', state: 'new' }])
  const reason = async (id: string, slug = 'exporter') => {
    const [hint] = Object.values(Object(await states(itemOf(id), [slug])))
    const sent = await mac(itemOf(id), {}, slug)
    expect(hint).toMatchObject({ state: 'blocked', error: Object(sent).error })
    return Object(sent).reason
  }
  expect(await reason(item.id, 'nowhere')).toBe('no-project')
  expect(await reason(add(2, { threadTs: '1500000000.000100' }))).toBe('other-room')
  expect(await reason(comment(3, 'gitlab'))).toBe('unsupported')
  expect(await reason(add(4, { channel: 'gmail', ts: 'mail:4' }))).toBe('unsupported')
  repo.connectionId = 'ssh-1'
  expect(await reason(item.id)).toBe('remote')
  expect(capture.launched).toEqual([])
  expect(capture.committed).toEqual([])
})

it.each<RpcCallerIdentity>([
  { kind: 'local-cli' },
  { kind: 'paired-device', deviceId: 'phone', agent: true }
])('an agent cannot press for the owner: %o', async (caller) => {
  lead('lead-1')
  const chosen = chosenOf(itemOf(add(1)))
  await expect(
    rpc('hq.sendCardToProject', { slug: 'exporter', ...chosen }, caller)
  ).rejects.toThrow('Only the owner')
  await expect(
    rpc('hq.projectLeadStates', { slugs: ['exporter'], ...chosen }, caller)
  ).rejects.toThrow('Only the owner')
  expect(capture.committed).toEqual([])
})

it('says so while HQ+ is still starting', async () => {
  const item = itemOf(add(1))
  expect(readHqIntake(item.refId)).not.toBeNull()
  provideHqCardToProject(null)
  await expect(phone(item)).rejects.toThrow('nothing was sent')
})
