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
import { canReceiveProjectIntake, projectChats } from './hq-project-launch'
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
