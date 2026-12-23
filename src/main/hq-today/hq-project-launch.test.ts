import { afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { pulseChats } from '../orca-plus/pulse/pulse-chat-links'
import { pulseRouter } from '../orca-plus/pulse/pulse-router'
import { getSession } from '../orca-plus/pulse/pulse-sessions'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import * as registry from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import * as native from '../orca-plus/waiting-replies/deliver-waiting-reply'
import type { HqJournalService } from '../hq-journal/hq-journal-service'
import { canReceiveProjectIntake, projectChats, startProjectLead } from './hq-project-launch'
import { initialize } from './hq-project-first-turn'

const id = 'abcdef12-1111-2222-3333-444444444444'
const worktreeId = 'r1::/workspace'
const repo = { id: 'r1', path: '/workspace' }
const tab = { id: 'tab', contentType: 'agent-session', entityId: id }
let pulse: PulseCore
let hqPath: string

afterEach(() => {
  vi.restoreAllMocks()
  pulse.close()
  rmSync(hqPath, { recursive: true, force: true })
})

function fixture() {
  pulse = new PulseCore(':memory:')
  hqPath = mkdtempSync(join(tmpdir(), 'board-lead-'))
  const chats = pulseChats(() => pulse)
  const runtime = {
    pulseChats: () => chats,
    pulseRouter: () => pulseRouter(() => pulse),
    pulseGetSession: (session: string) => getSession(pulse, session)
  } as unknown as OrcaRuntimeService
  const store = {
    getRepo: () => repo,
    getSettings: () => ({ hqPath }),
    getWorkspaceSession: () => ({ unifiedTabs: { [worktreeId]: [tab] } })
  } as unknown as Store
  pulse.db
    .prepare(`INSERT INTO sessions(session_id,worktree_id,address,workspace,project,state,opened_at,last_activity_at,parent_session_id) VALUES
    ('prior',?,'export/old','room','export','closed',1,2,NULL),
    (?,?,'export/current','room','export','waiting',1,?,'prior')`)
    .run(worktreeId, id, worktreeId, Date.now())
  return { runtime, store, chats }
}

it('keeps one open roleless project lead across plan spellings and handoff', async () => {
  const { runtime, store } = fixture()
  mkdirSync(join(hqPath, 'runs'))
  for (const ref of ['export/current', 'abcdef12', 'prior']) {
    writeFileSync(join(hqPath, 'runs', 'plan.md'), `Lead chat: ${ref}\n`)
    const team = await projectChats(runtime, store, {
      repoId: 'r1',
      project: 'export',
      room: 'room'
    })
    expect(team.find()?.sessionId).toBe(id)
    expect(team.find(id)?.sessionId).toBe(id)
  }
})

it('takes whichever open chat heads the owner card as a parent, yet never picks it unasked', async () => {
  const { runtime, store, chats } = fixture()
  mkdirSync(join(hqPath, 'runs'))
  const plan = (lead: string) =>
    writeFileSync(
      join(hqPath, 'runs', 'plan.md'),
      `Lead chat: ${lead}\n| # | Task | Status |\n| --- | --- | --- |\n| T1 | Export | DONE |\n`
    )
  const seen = async (room = 'room') => {
    const team = await projectChats(runtime, store, { repoId: 'r1', project: 'export', room })
    return { picked: team.find(), named: team.find(id)?.sessionId ?? null }
  }
  // It only handed work on: no role, no plan, nothing started from it.
  chats.link({ sessionId: 'helper', parentSessionId: id, via: 'send', at: 1 })
  expect(await seen()).toEqual({ picked: null, named: id })
  // Its plan is done, or names a later lead.
  plan('export/current')
  expect(await seen()).toEqual({ picked: null, named: id })
  plan('export/next (was: export/current)')
  expect(await seen()).toEqual({ picked: null, named: id })
  // A worker that outlived its lead, quiet for longer than a lead may be.
  chats.setRole({ sessionId: id, role: 'worker', at: 1 })
  pulse.db.prepare('UPDATE sessions SET last_activity_at = 1 WHERE session_id = ?').run(id)
  expect(await seen()).toEqual({ picked: null, named: id })
  // Its report could not come back: another room, or a closed chat.
  expect(await seen('other')).toEqual({ picked: null, named: null })
  pulse.db.prepare("UPDATE sessions SET state = 'closed' WHERE session_id = ?").run(id)
  expect(await seen()).toEqual({ picked: null, named: null })
})

it('withholds a pending role until the original submission settles and rolls back rejected starts', async () => {
  const { runtime, store, chats } = fixture()
  let accepted = false
  const submission = {
    clientMessageId: 'message',
    fence: 1,
    payloadFingerprint: 'key',
    dispatchState: 'accepted' as const,
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: 2
  }
  let permissionMode = 'full-access'
  vi.spyOn(registry, 'getStructuredAgentSessionHost').mockReturnValue({
    deps: {
      store: {
        getRecord: () => ({
          sessionId: id,
          permissionMode,
          lease: { runtimeFence: 1, unreconciled: false }
        })
      }
    },
    waitForSendSettlement: async () =>
      accepted ? { value: { clientMessageId: 'message', submission } } : undefined
  } as unknown as ReturnType<typeof registry.getStructuredAgentSessionHost>)
  expect(canReceiveProjectIntake(id)).toBe(false)
  permissionMode = 'auto'
  expect(canReceiveProjectIntake(id)).toBe(true)
  const sends: string[] = []
  vi.spyOn(native, 'submitNativeTurn').mockImplementation(async (sessionId) => {
    sends.push(sessionId)
    return {
      kind: 'sent',
      clientMessageId: 'message',
      commandFingerprint: 'key',
      submission: { ...submission, dispatchState: accepted ? 'rejected' : 'pending' }
    }
  })
  const start = (role: 'worker' | 'lead') =>
    initialize(
      runtime,
      store,
      'test',
      async () => {
        chats.setRole({ sessionId: id, role, at: Date.now() })
        return { ok: true, sessionId: id, worktreeId }
      },
      role,
      'test',
      async () => {}
    )
  await expect(start('lead')).rejects.toThrow('awaiting confirmation')
  expect(chats.roleOf(id)).toBeNull()
  accepted = true
  expect((await start('lead')).sessionId).toBe(id)
  expect(chats.roleOf(id)).toBe('lead')
  expect(sends).toEqual([id])
  await expect(start('worker')).rejects.toThrow('rejected')
  expect(chats.roleOf(id)).toBeNull()
})

const hqTree = 'hq::/hq'

/** The project's own folder is empty; the given leads are open in HQ, each named by its own plan. */
function hqLeads(leads: { id: string; plan: string; status?: string; role?: 'lead' | 'worker' }[]) {
  const { runtime, chats } = fixture()
  const tabs: Record<string, unknown[]> = { [worktreeId]: [], [hqTree]: [] }
  const store = {
    getRepo: (repoId: string) => ({ id: repoId, path: `/${repoId}`, displayName: repoId }),
    getSettings: () => ({ hqPath }),
    getWorkspaceSession: () => ({ unifiedTabs: tabs })
  } as unknown as Store
  mkdirSync(join(hqPath, 'runs'))
  writeFileSync(
    join(hqPath, 'board-projects.json'),
    JSON.stringify({
      room: {
        export: { label: 'Export', plans: { export: 'Export' }, parts: ['export-api'] },
        'export-api': { label: 'Export API', plans: { api: 'Export API' } }
      },
      private: { diary: { label: 'Diary', plans: { diary: 'Diary' } } }
    })
  )
  const open = (lead: (typeof leads)[number], from?: string) => {
    pulse.db
      .prepare(
        `INSERT INTO sessions(session_id,worktree_id,address,workspace,project,state,opened_at,last_activity_at,parent_session_id)
         VALUES (?,?,?,'_all','HQ','waiting',1,1,?)`
      )
      .run(lead.id, hqTree, `chat/${lead.id}`, from ?? null)
    chats.setRole({ sessionId: lead.id, role: lead.role ?? 'lead', at: 1 })
    tabs[hqTree].push({ id: `tab-${lead.id}`, contentType: 'agent-session', entityId: lead.id })
  }
  for (const lead of leads) {
    open(lead)
    writeFileSync(
      join(hqPath, 'runs', `2026-12-01-${lead.plan}.md`),
      `Lead chat: chat/${lead.id} (${lead.id})\n| # | Task | Status |\n| --- | --- | --- |\n| T1 | Work | ${lead.status ?? 'going'} |\n`
    )
  }
  const pick = async (project = 'export', room = 'room') =>
    (await projectChats(runtime, store, { repoId: 'r1', project, room })).find()?.sessionId ?? null
  return { runtime, store, chats, open, pick, tabs }
}

it("a lead open in HQ is the project's lead and no second one starts", async () => {
  const { pick, open, tabs, runtime, store } = hqLeads([
    { id: 'export-lead', plan: 'export-refunds' },
    { id: 'export-old', plan: 'export-done', status: 'DONE' },
    { id: 'export-worker', plan: 'export-side', role: 'worker' },
    { id: 'LEAD · Export', plan: 'nobody-knows' }
  ])
  expect(await pick()).toBe('export-lead')
  // «Start lead» gives back the open one; a launch would throw here, the runtime has none.
  const journal = {
    sources: async () => ({
      repos: [{ id: 'r1', path: '/r1', displayName: 'r1' }],
      hqPath,
      projectOfRepo: new Map([['r1', 'export']]),
      spaces: [{ slug: 'room', repoIds: ['r1'], projects: ['export'] }]
    })
  } as unknown as HqJournalService
  expect(await startProjectLead(runtime, store, journal, { repoId: 'r1' })).toEqual({
    ok: true,
    sessionId: 'export-lead',
    worktreeId: hqTree,
    tabId: 'tab-export-lead'
  })
  // The plan still names the chat before the handoff: its recorded successor leads.
  open({ id: 'export-next', plan: '' }, 'export-lead')
  expect(await pick()).toBe('export-next')
  // Two chats continue it: whichever spoke last is a guess, so the choice is the owner's.
  open({ id: 'export-rival', plan: '' }, 'export-lead')
  await expect(pick()).rejects.toThrow('Choose one of the open project leads')
  tabs[hqTree] = []
  expect(await pick()).toBeNull()
})

it('follows a lead that a plan names by its short id, with or without task rows', async () => {
  const { pick, open } = hqLeads([])
  const first = '12345678-1111-2222-3333-444444444444'
  open({ id: first, plan: '' })
  open({ id: 'export-next', plan: '' }, first)
  const plan = join(hqPath, 'runs', '2026-12-01-export-short.md')
  for (const rows of ['| # | Task | Status |\n| --- | --- | --- |\n| T1 | Work | going |\n', '']) {
    writeFileSync(plan, `Lead chat: lead (${first.slice(0, 8)})\n${rows}`)
    expect(await pick()).toBe('export-next')
  }
})

it('a lead of another room is never picked for this room', async () => {
  const { pick } = hqLeads([{ id: 'diary-lead', plan: 'diary-notes' }])
  expect(await pick()).toBeNull()
  expect(await pick('diary', 'room')).toBeNull()
  expect(await pick('diary', 'private')).toBe('diary-lead')
})

it('two leads of one project ask for a choice, and a part lead stands in only for a missing one', async () => {
  const part = { id: 'api-lead', plan: 'api-keys' }
  const own = { id: 'export-lead', plan: 'export-refunds' }
  const alone = hqLeads([part])
  expect(await alone.pick()).toBe('api-lead')
  expect(await alone.pick('export-api')).toBe('api-lead')
  pulse.close()
  rmSync(hqPath, { recursive: true, force: true })
  const both = hqLeads([part, own])
  expect(await both.pick()).toBe('export-lead')
  expect(await both.pick('export-api')).toBe('api-lead')
  pulse.close()
  rmSync(hqPath, { recursive: true, force: true })
  const two = hqLeads([own, { id: 'export-two', plan: 'export-invoices' }])
  await expect(two.pick()).rejects.toThrow('Choose one of the open project leads')
})
