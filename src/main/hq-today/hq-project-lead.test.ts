import { expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { pulseChats } from '../orca-plus/pulse/pulse-chat-links'
import { pulseRouter } from '../orca-plus/pulse/pulse-router'
import { intake } from '../orca-plus/pulse/pulse-intake'
import { getSession, noteSessions } from '../orca-plus/pulse/pulse-sessions'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import * as source from './hq-router-source'
import * as background from './hq-background-chat'
import * as native from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { hqRouterNoChatDeps } from './hq-router-fallback-deps'
import { hqUnassigned } from './hq-router-triage'
import { projectIntakeEnabled } from './hq-project-intake-policy'
import * as launches from './hq-project-launch'
import { startProjectLead } from './hq-project-launch'
import type { HqJournalService } from '../hq-journal/hq-journal-service'
import { confirmedProject } from './hq-project-lead'

const scope = {
  key: 'verified',
  room: 'work',
  placeProject: null,
  watchedLead: null,
  dmHistory: true,
  projects: ['exporter', 'reports'],
  repos: ['r1', 'r2'],
  projectOfRepo: new Map([
    ['r1', 'exporter'],
    ['r2', 'reports']
  ])
}
const card: HqIntake = {
  channel: 'C0001',
  ts: '1.001',
  threadTs: null,
  author: 'Someone',
  authorSlackId: 'U100',
  venue: 'channel',
  text: 'Please check exporter',
  links: [],
  files: [],
  permalink: null,
  at: 0,
  project: null,
  repoId: null,
  summary: '',
  route: { ...hqUnassigned('No assignment'), scope: scope.key }
}

it('requires unique project evidence in the verified room even with a stored suggestion', () => {
  expect(confirmedProject(scope, card, [])).toEqual({ repoId: 'r1', name: 'exporter' })
  expect(confirmedProject({ ...scope, repos: ['r2'] }, card, [])).toBeNull()
  expect(confirmedProject({ ...scope, placeProject: 'reports' }, card, [])).toBeNull()
  expect(confirmedProject(scope, { ...card, text: 'Check exporter and reports' }, [])).toBeNull()
  expect(
    confirmedProject(scope, { ...card, text: 'Please check', project: 'reports', repoId: 'r2' }, [])
  ).toBeNull()
})

it('serializes two real intake reservations through one first launch and refuses an ambiguous team', async () => {
  const c = new PulseCore(':memory:')
  const hqPath = mkdtempSync(join(tmpdir(), 'project-launch-'))
  try {
    const chats = pulseChats(() => c)
    const worktreeId = 'r1::/exporter'
    const tabs: { id: string; entityId: string; contentType: string }[] = []
    const store = {
      getSettings: () => ({ hqPath, hqFeedMode: 'mechanical', hqRouterNoChatAuto: true }),
      getRepo: () => ({ id: 'r1', path: '/exporter', displayName: 'exporter' }),
      getWorkspaceSession: () => ({ unifiedTabs: { [worktreeId]: tabs } })
    } as unknown as Store
    const runtime = {
      pulseRouter: () => pulseRouter(() => c),
      pulseChats: () => chats,
      pulseIntake: () => intake(() => c),
      pulseGetSession: (id: string) => getSession(c, id),
      pulseNoteSessions: (inputs: Parameters<typeof noteSessions>[1]) => noteSessions(c, inputs),
      pulseListInbox: () => [],
      pulseSetConversationChat: () => {}
    } as unknown as OrcaRuntimeService
    vi.spyOn(source, 'readHqRouterScope').mockResolvedValue(scope)
    const launch = (role: 'lead' | 'worker') => {
      const sessionId = `${role}-${tabs.length}`
      tabs.push({ id: sessionId, entityId: sessionId, contentType: 'agent-session' })
      chats.setRole({ sessionId, role, at: Date.now() })
      return { ok: true as const, sessionId, worktreeId, tabId: sessionId }
    }
    vi.spyOn(background, 'launchHqBackgroundChat').mockImplementation(
      async (_runtime, _target, options) => launch(options?.role === 'worker' ? 'worker' : 'lead')
    )
    vi.spyOn(background, 'limitHqChatToAuto').mockResolvedValue(true)
    const permission = vi.spyOn(launches, 'canReceiveProjectIntake').mockReturnValue(true)
    const deliveries: string[] = []
    vi.spyOn(native, 'submitNativeTurn').mockImplementation(
      async (id, _text, _sender, operation, validate) => {
        validate?.()
        deliveries.push(id)
        return {
          kind: 'sent',
          clientMessageId: operation,
          commandFingerprint: 'key',
          submission: {
            clientMessageId: operation,
            fence: 1,
            payloadFingerprint: 'key',
            dispatchState: 'accepted',
            providerItemId: null,
            reason: null,
            submittedAt: 1,
            resolvedAt: 2
          }
        }
      }
    )
    const deps = hqRouterNoChatDeps(store, runtime, {} as never)
    const send = (ts: string) => deps.start(null, 'Check', { ...card, ts, at: Date.now() })
    await Promise.all([send('1.001'), send('1.002')])
    expect(deliveries).toEqual(['lead-0', 'lead-0'])
    permission.mockReturnValue(false)
    expect(await send('1.009')).toEqual({ refused: 'lead-not-ready' })
    expect(deliveries).toHaveLength(2)
    permission.mockReturnValue(true)
    c.db.exec("UPDATE sessions SET state='closed' WHERE session_id='lead-0'")
    await send('1.003')
    expect(deliveries).toEqual(['lead-0', 'lead-0', 'lead-1'])
    c.db.exec("UPDATE sessions SET state='working' WHERE session_id='lead-0'")
    expect(await send('1.004')).toEqual({ refused: 'several-leads' })
    c.db.exec("UPDATE sessions SET last_activity_at=1 WHERE session_id='lead-0'")
    await send('1.005')
    expect(deliveries.at(-1)).toBe('lead-1')
    const journal = {
      sources: async () => ({
        repos: [store.getRepo('r1')],
        hqPath,
        projectOfRepo: scope.projectOfRepo,
        spaces: [{ slug: 'work', repoIds: scope.repos, projects: scope.projects }]
      })
    } as unknown as HqJournalService
    const manual = (parentSessionId?: string) =>
      startProjectLead(runtime, store, journal, { repoId: 'r1', agent: 'codex', parentSessionId })
    expect(await manual()).toMatchObject({ ok: true, sessionId: 'lead-1' })
    c.db.exec("UPDATE sessions SET state='closed' WHERE session_id='lead-0'")
    expect(await manual('lead-0')).toMatchObject({ ok: false })
    expect(tabs).toHaveLength(2)
    chats.clearRole('lead-1')
    // The owner's «+ chat» on a card headed by a chat with no role, no plan and nothing started from it.
    expect(await manual('lead-1')).toMatchObject({ ok: true, sessionId: 'worker-2' })
    expect(chats.reportParent('worker-2')?.sessionId).toBe('lead-1')
    mkdirSync(join(hqPath, 'runs'))
    writeFileSync(join(hqPath, 'runs', 'plan.md'), 'Lead chat: project/lead (lead-1)\n')
    await send('1.006')
    expect(deliveries.at(-1)).toBe('lead-1')
    expect(await manual('lead-1')).toMatchObject({ ok: true, sessionId: 'worker-3' })
    expect(chats.reportParent('worker-3')?.sessionId).toBe('lead-1')
    // The lead handed its team over and stayed open: card and report agree on the lead that has it now.
    tabs.push({ id: 'next', entityId: 'next', contentType: 'agent-session' })
    const next = { sessionId: 'next', address: null, parentSessionId: null, at: Date.now() }
    noteSessions(c, [{ ...getSession(c, 'lead-1')!, ...next }])
    const moved = { chat: 'worker-3', sessionId: 'worker-3', fromLead: 'lead-1', whole: true }
    chats.moveLead({ ...moved, toLead: 'next', toSessionId: 'next', at: Date.now() })
    expect(await manual('lead-1')).toMatchObject({ ok: true, sessionId: 'worker-5' })
    expect(chats.list().links.find((link) => link.sessionId === 'worker-5')).toMatchObject({
      parentSessionId: 'next'
    })
    expect(chats.reportParent('worker-5')?.sessionId).toBe('next')
    // The lead hands off between the pick and the send: its recorded successor takes the message, once.
    chats.setRole({ sessionId: 'next', role: 'lead', at: Date.now() })
    chats.clearRole('lead-1')
    writeFileSync(join(hqPath, 'runs', 'plan.md'), 'Lead chat: project/lead (next)\n')
    const before = deliveries.length
    permission.mockImplementationOnce(() => {
      tabs.push({ id: 'heir', entityId: 'heir', contentType: 'agent-session' })
      const heir = { sessionId: 'heir', address: null, parentSessionId: 'next', at: Date.now() }
      noteSessions(c, [{ ...getSession(c, 'next')!, ...heir }])
      chats.setRole({ sessionId: 'heir', role: 'lead', at: Date.now() })
      c.db.exec("UPDATE sessions SET state='closed' WHERE session_id='next'")
      return true
    })
    await send('1.007')
    expect(deliveries.slice(before)).toEqual(['heir'])
  } finally {
    vi.restoreAllMocks()
    c.close()
    rmSync(hqPath, { recursive: true, force: true })
  }
})

it('requires a matching owner policy to send ordinary requests beyond HQ', () => {
  const hqPath = mkdtempSync(join(tmpdir(), 'project-intake-'))
  try {
    const policy = join(hqPath, 'test.json')
    const direct = { ...card, via: 'mention' as const }
    expect(projectIntakeEnabled({ hqPath }, 'work', direct, policy)).toBe(false)
    writeFileSync(policy, JSON.stringify({ hqPath, autoLeadRooms: ['work'] }))
    expect(projectIntakeEnabled({ hqPath }, 'work', direct, policy)).toBe(true)
    expect(projectIntakeEnabled({ hqPath }, 'private', direct, policy)).toBe(false)
    expect(
      projectIntakeEnabled({ hqPath, hqRouterNoChatAuto: false }, 'work', direct, policy)
    ).toBe(false)
  } finally {
    rmSync(hqPath, { recursive: true, force: true })
  }
})
