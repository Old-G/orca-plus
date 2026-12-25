import { hqUnassigned } from './hq-router-triage'
import { expect, it, vi } from 'vitest'
import { hqIntakeKey, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import * as source from './hq-router-source'
import * as lead from './hq-project-lead'
import { projectReceiptPass } from './hq-project-receipts'
import { hqRouterLogKey } from './hq-intake-close-route'
import {
  HQ_TREE,
  c,
  card,
  hqPath,
  poll,
  project,
  scope,
  type World,
  registerRouterWorld,
  world
} from './hq-router-test-world'

registerRouterWorld()

const auto = (): Partial<HqIntake> => ({
  repoId: 'r1',
  project: 'exporter',
  text: 'Please check exporter',
  route: {
    ...hqUnassigned('No assignment'),
    scope: scope.key,
    askFirst: undefined,
    manual: undefined
  }
})

type Case = [
  reason: string,
  set: (w: World) => void,
  extra?: () => Partial<HqIntake>,
  repo?: string,
  prompt?: string
]
const cases: Case[] = [
  ['router-off', (w) => (w.settings.hqRouter = 'off')],
  ['review-off', (w) => (w.settings.hqFeedMode = 'classic')],
  ['too-old', () => {}, () => ({ at: 1 })],
  ['handled', (w) => w.up(card(), Date.now())],
  ['auto-off', (w) => (w.settings.hqRouterNoChatAuto = 'ask'), project, 'r1'],
  ['source-changed', () => {}, () => ({ channel: 'clickup' })],
  ['secret', () => {}, undefined, undefined, `token xoxb-${'1234567890'.repeat(3)}`],
  ['unverified', (w) => (w.state.scope = null)],
  [
    'hq-moved',
    (w) =>
      vi.spyOn(source, 'readHqRouterScope').mockImplementation(async () => {
        w.settings.hqPath = '/elsewhere'
        return scope as never
      })
  ],
  ['no-workspace', (w) => w.repos.shift()],
  [
    'project-unsure',
    () =>
      // The room allows the project, the message names none of its own.
      vi.spyOn(lead, 'confirmedProject').mockReturnValue(null),
    auto,
    'r1'
  ],
  ['hq-repo', (w) => (w.repos[1].path = hqPath), project],
  [
    'lead-permission',
    (w) => {
      w.openLead('lead')
      w.state.leadMode = 'full-access'
    },
    auto,
    'r1'
  ],
  [
    'secret',
    (w) => {
      w.openLead('lead')
      w.state.leadMode = 'full-access'
    },
    project,
    undefined,
    `token xoxb-${'1234567890'.repeat(3)}`
  ],
  [
    'lead-not-ready',
    (w) => {
      w.openLead('lead')
      w.state.fence = null
    },
    project
  ],
  [
    'lead-opening',
    (w) => {
      w.openLead('lead')
      c.db.exec("DELETE FROM sessions WHERE session_id='lead'")
    },
    project
  ],
  [
    'several-leads',
    (w) => {
      w.openLead('lead')
      w.openLead('second')
    },
    project
  ],
  ['tabs-unavailable', (w) => (w.state.layout = false), project],
  ['launch', (w) => (w.state.launch = 'failed')],
  ['launch', (w) => (w.state.launch = 'failed'), project],
  ['launch-elsewhere', (w) => (w.state.launch = 'terminal')],
  ['launch-elsewhere', (w) => (w.state.launch = 'terminal'), project],
  ['permission', (w) => (w.state.permission = false)],
  ['permission', (w) => (w.state.permission = false), project],
  ['new-chat-refused', (w) => (w.state.answer = 'refused')],
  [
    'refused',
    (w) => {
      w.openLead('lead')
      w.state.answer = 'refused'
    },
    project
  ],
  ['rejected', (w) => (w.state.answer = 'rejected')]
]

it.each(cases)('names the stop: %s', async (reason, set, extra, repo, prompt) => {
  const w = world()
  const deps = w.deps()
  set(w)
  expect(await deps.start(repo ?? null, prompt ?? 'Check', card(extra?.()))).toEqual({
    refused: reason
  })
  if (reason !== 'rejected') {
    expect(w.submitted).toEqual([])
  }
  expect(w.runtime.pulseIntake().turns.any()).toBe(false)
})

it('a slow HQ chat is waited for, never started twice, and its receipt closes the card', async () => {
  const w = world()
  w.state.answer = 'pending'
  const input = card()
  const key = hqIntakeKey(input)
  const cards = new Map([[key, input]])
  const log = await poll(w.deps(), cards)
  expect(log).toEqual(['no chat → waiting in chat-0'])
  expect(cards.get(key)).toMatchObject({ deliveryPending: true, noChat: { pick: 'hq' } })
  expect(cards.get(key)?.sent).toBeUndefined()

  // The next poll, a restart, and a copy of the card that lost its badge all start nothing.
  w.up(cards.get(key)!)
  await poll(w.deps(), cards, [key])
  await poll(w.deps(), new Map([[key, input]]), [key])
  expect(await w.deps().start(null, 'Check', input)).toEqual({ refused: 'handled' })
  expect(w.launched).toEqual(['chat-0'])
  expect(w.submitted).toEqual(['chat-0'])

  const told: string[] = []
  const pass = projectReceiptPass(w.runtime, () => hqPath, {
    note: (_key, line) => told.push(line)
  })
  await pass()
  expect(readHqIntake(w.inbox[0].refId)?.deliveryPending).toBe(true)
  w.state.settled = 'accepted'
  await pass()
  const done = readHqIntake(w.inbox[0].refId)
  expect(done?.sent).toMatchObject({ chat: 'chat-0' })
  expect(done?.deliveryPending).toBeUndefined()
  expect(told).toEqual(['no chat → taken by chat-0'])
  expect(w.runtime.pulseIntake().turns.any()).toBe(false)
  // A poll that began before the receipt still holds the old copy: the record gives its chat back.
  const stale = new Map([[key, input]])
  await poll(w.deps(), stale, [key])
  expect(stale.get(key)?.sent?.chat).toBe('chat-0')
  expect(w.submitted).toEqual(['chat-0'])
})

it("a busy lead's queue holds the message: the card waits with its project, nothing goes twice", async () => {
  const w = world()
  w.openLead('lead')
  w.state.answer = 'pending'
  const input = card(project())
  const key = hqIntakeKey(input)
  const cards = new Map([[key, input]])
  expect(await poll(w.deps(), cards)).toEqual(['no chat → waiting in lead'])
  expect(cards.get(key)).toMatchObject({ deliveryPending: true, project: 'exporter' })
  await poll(w.deps(), cards, [key])
  expect(w.submitted).toEqual(['lead'])
})

it('a message its chat gave back asks the owner and is not sent again, even after a restart', async () => {
  const w = world()
  w.state.answer = 'pending'
  const input = card()
  const key = hqIntakeKey(input)
  const cards = new Map([[key, input]])
  await poll(w.deps(), cards)
  w.up(cards.get(key)!)
  w.state.settled = 'rejected'
  await projectReceiptPass(w.runtime, () => hqPath)()
  const back = readHqIntake(w.inbox[0].refId)!
  expect(back.sent).toBeUndefined()
  expect(back.noChat?.stop).toBe('rejected')
  w.state.answer = 'accepted'
  await poll(w.deps(), new Map([[key, back]]), [key])
  expect(w.submitted).toEqual(['chat-0'])
})

it('a queued follow-up to an open HQ chat waits for its receipt too', async () => {
  const w = world()
  w.runtime.pulseNoteSessions([
    {
      sessionId: 'hq-chat',
      worktreeId: HQ_TREE.replace('/hq', hqPath),
      agent: 'claude',
      workspace: 'work',
      project: null,
      address: null,
      state: 'working',
      contextPct: null,
      taskRef: null,
      parentSessionId: null,
      at: Date.now()
    }
  ])
  const append = w.deps().append!
  expect(await append('gone', card())).toEqual({ refused: 'chat-closed' })
  w.state.answer = 'pending'
  expect(await append('hq-chat', card())).toEqual({
    pending: true,
    submitted: true,
    sessionId: 'hq-chat'
  })
  expect(w.runtime.pulseIntake().turns.hasProject()).toBe(true)
  expect(await append('hq-chat', card())).toEqual({ pending: true, sessionId: 'hq-chat' })
  expect(w.submitted).toEqual(['hq-chat'])
})

it('tries a temporary stop again, three times at most, and a rule never', async () => {
  const later = () => vi.setSystemTime(Date.now() + 2 * 60_000)
  const w = world()
  const input = card()
  const key = hqIntakeKey(input)
  const cards = new Map([[key, input]])
  const deps = w.deps()
  const log: string[] = []
  w.state.launch = 'failed'
  await poll(deps, cards, [], log)
  w.state.launch = 'ok'
  await poll(deps, cards, [key], log)
  expect(w.launched).toEqual([])
  expect(cards.get(key)?.noChat?.stop).toBe('launch')
  later()
  await Promise.all([poll(deps, cards, [key], log), poll(deps, cards, [key], log)])
  expect(log).toEqual(['no chat → start failed: launch, try 1 of 3', 'no chat → sent to hq chat-0'])
  expect(cards.get(key)?.noChat?.stop).toBeUndefined()
  later()
  await poll(deps, cards, [key], log)
  expect(w.submitted).toEqual(['chat-0'])

  const other = card({ ts: '2.001', authorSlackId: 'U200' })
  const lost = new Map([['other', other]])
  w.state.launch = 'failed'
  const tries: string[] = []
  for (let i = 0; i < 6; i++) {
    await poll(deps, lost, ['other'], tries)
    later()
  }
  expect(tries).toEqual([
    'no chat → start failed: launch, try 1 of 3',
    'no chat → start failed: launch, try 2 of 3',
    'no chat → start failed: launch, the card asks'
  ])

  w.state.launch = 'ok'
  w.state.permission = false
  const ruled = new Map([['ruled', card({ ts: '3.001', authorSlackId: 'U300' })]])
  const rule: string[] = []
  await poll(deps, ruled, [], rule)
  w.state.permission = true
  later()
  await poll(deps, ruled, ['ruled'], rule)
  await poll(w.deps(), ruled, ['ruled'])
  expect(rule).toEqual(['no chat → start failed: permission, the card asks'])
  expect(w.submitted).toEqual(['chat-0'])
})

it('a retry stops when the owner placed the card meanwhile, up to the moment of sending', async () => {
  const w = world()
  w.openLead('lead')
  const input = card(auto())
  w.up(input)
  w.state.beforeSubmit = () => (w.inbox[0].doneAt = Date.now())
  expect(await w.deps().start('r1', 'Check', input)).toEqual({ refused: 'handled' })
  expect(await w.deps().start('r1', 'Check', input)).toEqual({ refused: 'handled' })
  expect(w.submitted).toEqual([])
})

it.each(['hq', 'lead'])(
  'a queued message gets its mark at once, and loses it when given back: %s',
  async (to) => {
    const w = world()
    if (to === 'lead') {
      w.openLead('lead')
    }
    w.state.answer = 'pending'
    const input = card(to === 'lead' ? project() : {})
    const key = hqIntakeKey(input)
    const cards = new Map([[key, input]])
    const marks: boolean[] = []
    await poll(w.deps(), cards, [], [], marks)
    expect(marks).toEqual([true])
    w.up(cards.get(key)!)
    await poll(w.deps(), cards, [key], [], marks)
    expect(marks).toEqual([true])
    w.state.settled = 'rejected'
    await projectReceiptPass(w.runtime, () => hqPath, { taken: (_card, on) => marks.push(on) })()
    expect(marks).toEqual([true, false])
  }
)

it('a message no chat took gets no mark', async () => {
  const w = world()
  w.state.answer = 'refused'
  const input = card()
  const marks: boolean[] = []
  await poll(w.deps(), new Map([[hqIntakeKey(input), input]]), [], [], marks)
  expect(marks).toEqual([])
})

it('a chat that finished before its receipt was read still counts as done with the message', async () => {
  const w = world()
  w.openLead('lead')
  w.state.answer = 'pending'
  const input = card(project())
  const key = hqRouterLogKey(input)
  const cards = new Map([[hqIntakeKey(input), input]])
  w.runtime
    .pulseRouter()
    .logRoute({ key, at: Date.now(), how: 'model', target: 'new', top: [], auto: false })
  await poll(w.deps(), cards)
  w.up(cards.get(hqIntakeKey(input))!)
  const since = Date.now()
  vi.setSystemTime(since + 30_000)
  c.db
    .prepare("UPDATE sessions SET state='closed', closed_at=? WHERE session_id='lead'")
    .run(Date.now())
  vi.setSystemTime(since + 120_000)
  w.state.settled = 'accepted'
  await projectReceiptPass(w.runtime, () => hqPath)()
  expect(w.runtime.pulseRouter().closedCards(since)).toMatchObject([{ key, chat: 'lead' }])
})

it('a new message folded into a card does not hold back its retry', async () => {
  const w = world()
  // With the HQ review off, only the retry schedule lets an open card start again.
  w.settings.hqFeedMode = 'classic'
  const input = card(auto())
  const key = hqIntakeKey(input)
  const cards = new Map([[key, input]])
  const deps = w.deps()
  w.state.launch = 'failed'
  await poll(deps, cards)
  expect(cards.get(key)?.noChat?.stop).toBe('launch')
  cards.set(key, { ...cards.get(key)!, more: ['1.002'] })
  w.state.launch = 'ok'
  await poll(deps, cards, [key])
  expect(w.submitted).toEqual([])
  vi.setSystemTime(Date.now() + 2 * 60_000)
  await poll(deps, cards, [key])
  await poll(deps, cards, [key])
  expect(w.submitted).toEqual(['chat-0'])
})

it('two messages in a row to a project without a lead open one chat, its tab not saved yet', async () => {
  const w = world()
  w.state.tabSaved = false
  const deps = w.deps()
  const first = await deps.start(null, 'Check', card(project()))
  const second = await deps.start(null, 'Check', card({ ...project(), ts: '2.001' }))
  expect(first).toMatchObject({ sessionId: 'chat-0' })
  expect(second).toMatchObject({ sessionId: 'chat-0' })
  expect(w.launched).toEqual(['chat-0'])
  expect(w.submitted).toEqual(['chat-0', 'chat-0'])
  // The window has saved it since: still the same one lead, not counted twice.
  w.tabs.push({ id: 'chat-0', entityId: 'chat-0', contentType: 'agent-session' })
  await deps.start(null, 'Check', card({ ...project(), ts: '3.001' }))
  expect(w.launched).toEqual(['chat-0'])
})

it('a new lead closed before its tab was saved gets nothing more', async () => {
  const w = world()
  w.state.tabSaved = false
  const deps = w.deps()
  await deps.start(null, 'Check', card(project()))
  w.hostTabs.delete('chat-0')
  await deps.start(null, 'Check', card({ ...project(), ts: '2.001' }))
  expect(w.submitted).toEqual(['chat-0', 'chat-1'])
})
