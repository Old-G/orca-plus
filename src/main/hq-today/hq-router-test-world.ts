import { hqRouterNoChatDeps } from './hq-router-fallback-deps'
import { hqUnassigned } from './hq-router-triage'
import { afterEach, beforeEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hqIntakeBellItem, hqIntakeKey, type HqIntake } from '../../shared/hq-slack-intake'
import type { AgentJournalDispatchState } from '../../shared/agent-session/journal/agent-session-journal-types'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { pulseChats } from '../orca-plus/pulse/pulse-chat-links'
import { pulseRouter } from '../orca-plus/pulse/pulse-router'
import { intake } from '../orca-plus/pulse/pulse-intake'
import { getSession, noteSessions } from '../orca-plus/pulse/pulse-sessions'
import * as native from '../orca-plus/waiting-replies/deliver-waiting-reply'
import * as registry from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import * as source from './hq-router-source'
import * as background from './hq-background-chat'
import { applyNoChat, type HqRouterNoChatDeps } from './hq-router-fallback'

export const scope = {
  key: 'verified',
  room: 'work',
  placeProject: null,
  watchedLead: null,
  dmHistory: true,
  projects: ['exporter'],
  repos: ['r1'],
  projectOfRepo: new Map([['r1', 'exporter']])
}
export const HQ_TREE = 'hq::/hq'
export const PROJECT_TREE = 'r1::/exporter'

type Answer = AgentJournalDispatchState | 'refused'
type Tab = { id: string; entityId: string; contentType: string }

export let c: PulseCore
export let hqPath: string
/** Call once per test file: a fresh store and HQ folder for every test. */
export function registerRouterWorld(): void {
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
}

/** The real deps over a real store; only the launch, the native send and the room lookup are stand-ins. */
export function world() {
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
    /** Off: a new chat's tab is on the host, but the window has not saved it in its layout yet. */
    tabSaved: true,
    scope: scope as typeof scope | null,
    beforeSubmit: () => {}
  }
  const hostTabs = new Map<string, string>()
  const launched: string[] = []
  const submitted: string[] = []
  const prompts: string[] = []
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
    tabs: { getSessionTabId: (sessionId: string) => hostTabs.get(sessionId) ?? null },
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
        hostTabs.set(sessionId, sessionId)
        if (state.tabSaved) {
          tabs.push({ id: sessionId, entityId: sessionId, contentType: 'agent-session' })
        }
        chats.setRole({ sessionId, role: options.role, at: Date.now() })
      }
      const worktreeId = target.kind === 'existing' ? target.worktreeId : ''
      return { ok: true, sessionId, worktreeId, tabId: sessionId }
    }
  )
  vi.spyOn(background, 'limitHqChatToAuto').mockImplementation(async () => state.permission)
  vi.spyOn(native, 'submitNativeTurn').mockImplementation(
    async (id, text, _sender, operation, validate) => {
      state.beforeSubmit()
      validate?.()
      if (state.answer === 'refused') {
        return null
      }
      submitted.push(id)
      prompts.push(text)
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
  /** The session record a launched HQ chat writes once it is up. */
  const openHq = (sessionId: string, state: 'working' | 'closed' = 'working') =>
    noteSessions(c, [
      {
        sessionId,
        worktreeId: `hq::${hqPath}`,
        agent: 'claude',
        workspace: 'work',
        project: null,
        address: null,
        state,
        contextPct: null,
        taskRef: null,
        parentSessionId: null,
        at: Date.now()
      }
    ])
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
    hostTabs,
    state,
    launched,
    submitted,
    prompts,
    store,
    runtime,
    deps,
    inbox,
    openLead,
    openHq,
    up
  }
}
export type World = ReturnType<typeof world>

export const card = (extra: Partial<HqIntake> = {}): HqIntake => ({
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
export const project = (): Partial<HqIntake> => ({ text: 'Please check exporter' })
export const poll = async (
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
