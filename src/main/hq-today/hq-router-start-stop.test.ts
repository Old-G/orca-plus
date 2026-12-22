import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  hqIntakeKey,
  readHqIntake,
  type HqIntake
} from '../../shared/hq-slack-intake'
import type { AgentJournalDispatchState } from '../../shared/agent-session/journal/agent-session-journal-types'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { pulseChats } from '../orca-plus/pulse/pulse-chat-links'
import { pulseRouter } from '../orca-plus/pulse/pulse-router'
import { intake } from '../orca-plus/pulse/pulse-intake'
import { listInbox, syncInboxKind } from '../orca-plus/pulse/pulse-inbox'
import { setInboxCard } from '../orca-plus/pulse/pulse-inbox-card'
import { getSession, noteSessions } from '../orca-plus/pulse/pulse-sessions'
import * as native from '../orca-plus/waiting-replies/deliver-waiting-reply'
import * as registry from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import * as source from './hq-router-source'
import * as lead from './hq-project-lead'
import * as background from './hq-background-chat'
import { syncedIntakes, withTurnBadge } from './hq-intake-turn'
import { projectReceiptPass } from './hq-project-receipts'
import { applyNoChat, type HqRouterNoChatDeps } from './hq-router-fallback'
import { hqRouterNoChatDeps } from './hq-router-fallback-deps'
import { hqRouterLogKey } from './hq-intake-close-route'
import { hqUnassigned } from './hq-router-triage'

const scope = {
  key: 'verified',
  room: 'work',
  placeProject: null,
  watchedLead: null,
  dmHistory: true,
  projects: ['exporter'],
  repos: ['r1'],
  projectOfRepo: new Map([['r1', 'exporter']])
}
const HQ_TREE = 'hq::/hq'
const PROJECT_TREE = 'r1::/exporter'

type Answer = AgentJournalDispatchState | 'refused'
type Tab = { id: string; entityId: string; contentType: string }

let c: PulseCore
let hqPath: string
beforeEach(() => {
  // A frozen clock: a second `deps()` is a restart inside the review window.
  vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
  c = new PulseCore(':memory:')
  hqPath = mkdtempSync(join(tmpdir(), 'router-stop-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  c.close()
  rmSync(hqPath, { recursive: true, force: true })
})

/** The real deps over a real store; only the launch, the native send and the room lookup are stand-ins. */
function world() {
  const settings: Record<string, unknown> = {
    hqPath,
    hqFeedMode: 'mechanical',
    hqRouterNoChatAuto: true
  }
  const repos = [
    { id: 'hq', path: hqPath, displayName: 'HQ' },
    { id: 'r1', path: '/exporter', displayName: 'exporter' }
  ]
  const tabs: Tab[] = []
  const chats = pulseChats(() => c)
  const inbox: { id: string; dedupeKey: string; refId: string | null; doneAt: number | null }[] = []
  const state = {
    answer: 'accepted' as Answer,
    settled: 'pending' as AgentJournalDispatchState,
    launch: 'ok' as 'ok' | 'failed' | 'terminal',
    permission: true,
    leadMode: 'auto',
    fence: 1 as number | null,
    layout: true,
    scope: scope as typeof scope | null,
    beforeSubmit: () => {}
  }
  const launched: string[] = []
  const submitted: string[] = []
  const store = {
    getSettings: () => settings,
    getRepos: () => repos,
    getRepo: (id: string) => repos.find((repo) => repo.id === id),
    getWorkspaceSession: () =>
      state.layout ? { unifiedTabs: { [PROJECT_TREE]: tabs } } : { unifiedTabs: undefined }
  } as unknown as Store
  const runtime = {
    pulseRouter: () => pulseRouter(() => c),
    pulseChats: () => chats,
    pulseIntake: () => intake(() => c),
    pulseGetSession: (id: string) => getSession(c, id),
    pulseNoteSessions: (inputs: Parameters<typeof noteSessions>[1]) => noteSessions(c, inputs),
    pulseListInbox: (done: boolean) => inbox.filter((row) => done || row.doneAt === null),
    pulseSetInboxCard: (id: string, change: { refId: string | null }) => {
      inbox.find((row) => row.id === id)!.refId = change.refId
    },
    pulseListWaitingReplyClaims: () => [],
    pulseSetConversationChat: () => {}
  } as unknown as OrcaRuntimeService
  vi.spyOn(source, 'readHqRouterScope').mockImplementation(async () => state.scope as never)
  vi.spyOn(registry, 'getStructuredAgentSessionHost').mockImplementation(
    () => host as unknown as ReturnType<typeof registry.getStructuredAgentSessionHost>
  )
  const submission = (id: string, dispatchState: AgentJournalDispatchState) => ({
    clientMessageId: id,
    fence: 1,
    payloadFingerprint: 'key',
    dispatchState,
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: null
  })
  const host = {
    waitForSendSettlement: async (_chat: string, id: string) => ({
      value: { clientMessageId: id, submission: submission(id, state.settled) }
    }),
    deps: {
      store: {
        getRecord: (sessionId: string) => ({
          sessionId,
          permissionMode: state.leadMode,
          lease: { runtimeFence: state.fence, unreconciled: false }
        })
      }
    }
  }
  vi.spyOn(background, 'launchHqBackgroundChat').mockImplementation(
    async (_runtime, target, options) => {
      if (state.launch !== 'ok') {
        return state.launch === 'failed'
          ? { ok: false, error: 'offline' }
          : { ok: false, error: 'The agent started in a terminal.', opened: true }
      }
      const sessionId = `chat-${launched.length}`
      launched.push(sessionId)
      if (options?.role) {
        tabs.push({ id: sessionId, entityId: sessionId, contentType: 'agent-session' })
        chats.setRole({ sessionId, role: options.role, at: Date.now() })
      }
      const worktreeId = target.kind === 'existing' ? target.worktreeId : ''
      return { ok: true, sessionId, worktreeId, tabId: sessionId }
    }
  )
  vi.spyOn(background, 'limitHqChatToAuto').mockImplementation(async () => state.permission)
  vi.spyOn(native, 'submitNativeTurn').mockImplementation(
    async (id, _text, _sender, operation, validate) => {
      state.beforeSubmit()
      validate?.()
      if (state.answer === 'refused') {
        return null
      }
      submitted.push(id)
      return {
        kind: 'sent',
        clientMessageId: operation,
        commandFingerprint: 'key',
        submission: submission(operation, state.answer)
      }
    }
  )
  const deps = (): HqRouterNoChatDeps => ({
    ...hqRouterNoChatDeps(store, runtime, {} as never),
    freePercent: () => 90,
    now: () => Date.now()
  })
  const openLead = (id: string) => {
    tabs.push({ id, entityId: id, contentType: 'agent-session' })
    chats.setRole({ sessionId: id, role: 'lead', at: Date.now() })
    noteSessions(c, [
      {
        sessionId: id,
        worktreeId: PROJECT_TREE,
        agent: 'claude',
        workspace: 'work',
        project: 'exporter',
        address: null,
        state: 'waiting',
        contextPct: null,
        taskRef: null,
        parentSessionId: null,
        at: Date.now()
      }
    ])
  }
  const up = (card: HqIntake, doneAt: number | null = null) =>
    inbox.push({
      id: 'row',
      dedupeKey: hqIntakeKey(card),
      refId: hqIntakeBellItem(card).refId ?? null,
      doneAt
    })
  return {
    settings,
    repos,
    tabs,
    state,
    launched,
    submitted,
    store,
    runtime,
    deps,
    inbox,
    openLead,
    up
  }
}
type World = ReturnType<typeof world>

const card = (extra: Partial<HqIntake> = {}): HqIntake => ({
  channel: 'D0001',
  ts: '1.001',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'Please check the numbers',
  links: [],
  files: [],
  permalink: null,
  at: Date.now(),
  project: null,
  repoId: null,
  summary: '',
  route: { ...hqUnassigned('No assignment'), scope: scope.key },
  ...extra
})
const project = (): Partial<HqIntake> => ({ text: 'Please check exporter' })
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
    project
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

const poll = async (
  deps: HqRouterNoChatDeps,
  cards: Map<string, HqIntake>,
  raised: string[] = [],
  log: string[] = [],
  marks: boolean[] = []
) => {
  await applyNoChat(
    cards,
    new Map(raised.map((key) => [key, null])),
    new Set(),
    deps,
    (_key, line) => log.push(line),
    undefined,
    (_card, on) => marks.push(on)
  )
  return log
}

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
  expect(await append('hq-chat', card())).toEqual({ pending: true, sessionId: 'hq-chat' })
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

it('the badge follows the recorded turn, not the copy a poll holds', () => {
  const w = world()
  const { turns } = w.runtime.pulseIntake()
  const plain = hqIntakeBellItem(card())
  expect(withTurnBadge(turns, plain)).toBe(plain)
  const stale = hqIntakeBellItem(card({ deliveryPending: true }))
  expect(readHqIntake(withTurnBadge(turns, stale).refId ?? null)?.deliveryPending).toBeUndefined()
  turns.claim(card(), { operation: 'op', message: 'op', chat: 'chat', scope: scope.key })
  expect(readHqIntake(withTurnBadge(turns, plain).refId ?? null)?.deliveryPending).toBe(true)
})

it.each(['sent', 'accepted', 'rejected'] as const)(
  'a poll that read the card before its turn was %s leaves the newer card alone',
  async (settled) => {
    const w = world()
    const { turns } = w.runtime.pulseIntake()
    const rows = () => listInbox(c, { kind: HQ_INTAKE_KIND })
    Object.assign(w.runtime, {
      pulseListInbox: rows,
      pulseSetInboxCard: (id: string, change: Parameters<typeof setInboxCard>[2]) =>
        setInboxCard(c, id, change)
    })
    const sync = (held: HqIntake) => {
      const item = { ...hqIntakeBellItem(held), dedupeKey: hqIntakeKey(held) }
      syncInboxKind(c, HQ_INTAKE_KIND, syncedIntakes(turns, [item], rows()))
    }
    w.state.answer = 'pending'
    const input = card()
    const cards = new Map([[hqIntakeKey(input), input]])
    await poll(w.deps(), cards)
    const waiting = cards.get(hqIntakeKey(input))!
    sync(waiting)
    expect(readHqIntake(rows()[0].refId)?.deliveryPending).toBe(true)
    if (settled === 'sent') {
      sync(input)
      expect(readHqIntake(rows()[0].refId)).toMatchObject({ deliveryPending: true, noChat: {} })
      return
    }
    w.state.settled = settled
    await projectReceiptPass(w.runtime, () => hqPath)()
    const before = rows()[0].refId
    sync(waiting)
    expect(rows()[0].refId).toBe(before)
    const live = readHqIntake(before)
    expect(live?.deliveryPending).toBeUndefined()
    expect(settled === 'accepted' ? live?.sent?.chat : live?.noChat?.stop).toBe(
      settled === 'accepted' ? 'chat-0' : 'rejected'
    )
    expect(w.submitted).toEqual(['chat-0'])
  }
)

it('a stale badge with no settled card behind it is cleared', () => {
  const w = world()
  const { turns } = w.runtime.pulseIntake()
  const item = { ...hqIntakeBellItem(card({ deliveryPending: true })), dedupeKey: 'k' }
  for (const open of [[], [{ dedupeKey: 'k', refId: item.refId ?? null }]]) {
    const [next] = syncedIntakes(turns, [item], open)
    expect(readHqIntake(next.refId ?? null)?.deliveryPending).toBeUndefined()
    expect(next.replaces).toBe('k')
  }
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
