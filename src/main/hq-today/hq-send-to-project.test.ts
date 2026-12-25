import { beforeEach, expect, it, vi } from 'vitest'
import {
  add,
  actionOf,
  call,
  chosenOf,
  commands,
  db,
  dir,
  oge,
  open,
  repo,
  shown,
  tabs
} from './oge-actions.test-fixture'
import type { HqIntake, HqIntakeSelection } from '../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../shared/pulse-types'
import { capture } from './hq-legacy-route-host.test-fixture'

vi.mock('../hq-project-pages/hq-project-pages', () => ({
  listHqProjectPages: async () => [{ repoId: 'repo', slug: 'exporter' }]
}))

const TREE = 'repo::/repo'
const project = (item: PulseInboxItem, over: Partial<HqIntakeSelection> = {}, slug = 'exporter') =>
  call('hqIntake:sendToProject', slug, { ...chosenOf(item), ...over })
const itemOf = (id: string) => db.getInboxItem(id)!
const lead = (sessionId: string) => {
  commands.pulseChats().setRole({ sessionId, role: 'lead', at: 1 })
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
  tabs[TREE] = [
    ...(tabs[TREE] ?? []),
    { id: `tab-${sessionId}`, contentType: 'agent-session', entityId: sessionId }
  ]
}

beforeEach(() => {
  tabs[TREE] = []
  capture.worktree = TREE
  capture.checkpoint = (phase) => {
    if (phase === 'launch') {
      commands.pulseChats().setRole({ sessionId: 'new', role: 'lead', at: 1 })
    }
  }
})

it('an open lead gets every folded line and the note, and the card closes', async () => {
  lead('lead-1')
  const router = commands.pulseRouter()
  const choices = vi.spyOn(router, 'logProjectChoice')
  vi.spyOn(commands, 'pulseRouter').mockReturnValue(router)
  const ids = [add(1), add(2, { threadTs: '1700000000.000100' }), add(3)]
  await oge(ids)
  expect(await project(await shown(), { note: 'start with the second one' })).toEqual({
    state: 'sent',
    project: 'exporter',
    sessionId: 'lead-1',
    started: false
  })
  expect(capture.launched).toEqual([])
  expect(capture.sessions).toEqual(['lead-1'])
  for (const line of ['message 1', 'message 2', 'message 3', 'note: start with the second one']) {
    expect(capture.committed[0]).toContain(line)
  }
  expect(ids.map(actionOf)).toEqual(['sent', 'sent', 'sent'])
  expect(choices).toHaveBeenCalledExactlyOnceWith(
    'slack:D1:1800000001.000100',
    'exporter',
    expect.any(Number)
  )
})

it('the words the owner edited go instead of the message', async () => {
  lead('lead-1')
  const id = add(1)
  await project(itemOf(id), { text: 'only the export part' })
  expect(capture.committed[0]).toContain('only the export part')
  expect(capture.committed[0]).not.toContain('message 1')
})

it('a project without a lead gets one chat for two cards in a row, before its tab is saved', async () => {
  const [first, second] = [add(1), add(2)]
  const [one, two] = await Promise.all([project(itemOf(first)), project(itemOf(second))])
  expect(one).toMatchObject({ state: 'sent', sessionId: 'new', started: true, tabId: 'tab' })
  expect(two).toMatchObject({ state: 'sent', sessionId: 'new', started: false })
  expect(capture.launched).toMatchObject([{ options: { role: 'lead' } }])
  expect(capture.sessions).toEqual(['new', 'new'])
  expect(capture.committed[0]).toContain('You are the lead for project "exporter"')
  expect(capture.committed[0]).toContain('message 1')
  expect(capture.committed[1]).toContain('message 2')
  expect(open()).toEqual([])
})

it('a card pressed twice goes once', async () => {
  lead('lead-1')
  const channel = add(1, { venue: 'channel', directRequest: undefined })
  const item = itemOf(channel)
  await Promise.all([project(item), project(item)])
  await project(item)
  expect(capture.sessions).toEqual(['lead-1'])
  expect(actionOf(channel)).toBe('sent')
})

it('an unconfirmed send is asked about, never repeated, and closes the card once it lands', async () => {
  lead('lead-1')
  capture.sent = null
  capture.settlement = 'pending'
  const id = add(1)
  expect(await project(itemOf(id))).toMatchObject({
    state: 'waiting',
    project: 'exporter',
    waitingFor: 'lead-1'
  })
  expect(open()).toEqual([id])
  expect(await project(itemOf(id))).toMatchObject({ state: 'waiting' })
  capture.settlement = 'accepted'
  expect(await project(itemOf(id), { check: true })).toMatchObject({
    state: 'sent',
    sessionId: 'lead-1'
  })
  expect(capture.sessions).toEqual(['lead-1'])
  expect(actionOf(id)).toBe('sent')
})

it.each([
  ['remote', () => (repo.connectionId = 'ssh-1'), 'exporter'],
  ['hq', () => (repo.path = dir), 'exporter'],
  ['no-project', () => {}, 'nowhere'],
  ['unverified', () => {}, 'exporter', { threadTs: '1600000000.000100' }],
  ['other-room', () => {}, 'exporter', { threadTs: '1500000000.000100' }]
])(
  'refuses %s with a sentence and leaves the card',
  async (reason, set, slug, over?: Partial<HqIntake>) => {
    lead('lead-1')
    set()
    const id = add(1, over)
    const result = await project(itemOf(id), {}, slug)
    expect(result).toMatchObject({
      state: 'refused',
      reason,
      error: expect.stringMatching(/\w+.*\.$/)
    })
    expect(capture.launched).toEqual([])
    expect(capture.committed).toEqual([])
    expect(open()).toEqual([id])
  }
)

it('a chat that did not open leaves the card, and the next press sends it', async () => {
  capture.launchFails = true
  const id = add(1)
  expect(await project(itemOf(id))).toMatchObject({ state: 'refused', reason: 'launch' })
  expect(open()).toEqual([id])
  expect(capture.committed).toEqual([])
  capture.launchFails = false
  expect(await project(itemOf(id))).toMatchObject({
    state: 'sent',
    sessionId: 'new',
    started: true
  })
  expect(capture.committed[0]).toContain('message 1')
  expect(open()).toEqual([])
})

it('two open leads are not guessed between', async () => {
  lead('lead-1')
  lead('lead-2')
  const id = add(1)
  expect(await project(itemOf(id))).toMatchObject({ state: 'refused', reason: 'several-leads' })
  expect(capture.committed).toEqual([])
  expect(open()).toEqual([id])
})

const routerSent = (n: number, chat: string) =>
  commands.pulseRouter().recordSend(`slack:D1:${1_800_000_000 + n}.000100`, chat, 1)

it('a card the router already gave this lead is closed, not sent again', async () => {
  lead('lead-1')
  routerSent(1, 'lead-1')
  const id = add(1)
  expect(await project(itemOf(id))).toEqual({
    state: 'sent',
    project: 'exporter',
    sessionId: 'lead-1',
    started: false
  })
  expect(capture.committed).toEqual([])
  expect(actionOf(id)).toBe('sent')
})

it('the lead still gets the lines the router did not give it, and any note of the owner', async () => {
  lead('lead-1')
  routerSent(1, 'lead-1')
  const ids = [add(1), add(2)]
  await oge(ids)
  await project(await shown())
  expect(capture.committed[0]).toContain('message 2')
  routerSent(3, 'lead-1')
  await project(itemOf(add(3)), { note: 'today please' })
  expect(capture.committed[1]).toContain('today please')
})

it('a new lead that did not take its first message gets its instructions with the next one', async () => {
  capture.sent = 'rejected'
  const id = add(1)
  expect(await project(itemOf(id))).toMatchObject({ state: 'refused', reason: 'rejected' })
  expect(open()).toEqual([id])
  capture.sent = 'accepted'
  expect(await project(itemOf(id))).toMatchObject({ state: 'sent', sessionId: 'new' })
  expect(capture.launched).toHaveLength(1)
  expect(capture.committed).toHaveLength(2)
  expect(capture.committed[1]).toContain('You are the lead for project "exporter"')
})

it('a lead that said the card is not its own gets it when the owner presses its project', async () => {
  lead('lead-1')
  routerSent(1, 'lead-1')
  commands.pulseRouter().recordRefusal(`slack:D1:${1_800_000_001}.000100`, 'lead-1', 2, 'not mine')
  const id = add(1, { sent: { chat: 'lead-1', title: 'Lead', at: 1 } })
  expect(await project(itemOf(id))).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(capture.committed[0]).toContain('message 1')
})
