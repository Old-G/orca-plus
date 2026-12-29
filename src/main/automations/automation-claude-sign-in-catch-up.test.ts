import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { TICK_MS, tickAt } from './testing/automation-service-tick.test-fixture'
import { AutomationService } from './automation-service'
import {
  claudeAutomationIdsSignedInHere,
  claudeSignInRestored,
  openClaudeSignInDebts
} from './dispatch/claude-sign-in-catch-up'
import { claudeSignInFacts, provideClaudeSignInFacts } from './dispatch/claude-sign-in-facts'
import { withClaudeSignInRefusal } from './observation/claude-sign-in-refusal'
import type { AutomationRunCompletionObservation } from './observation/run-completion-watcher'
import type { AutomationServiceOptions } from './automation-service-options'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type * as PrecheckRunner from './dispatch/precheck-runner'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { Store } from '../persistence/loading-store/store'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const runPrecheck = vi.hoisted(() =>
  vi.fn(async ({ precheck }: { precheck: { command: string } }) => ({
    command: precheck.command,
    exitCode: 0,
    timedOut: false,
    durationMs: 1,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    error: null,
    startedAt: 1,
    completedAt: 2
  }))
)
vi.mock('./dispatch/precheck-runner', async (original) => ({
  ...(await original<typeof PrecheckRunner>()),
  runAutomationPrecheck: runPrecheck
}))

const WORKSPACE_ID = 'r1::/repo'
const at = (time: string) => new Date(`2026-05-13T${time}`).getTime()
const realSetTimeout = globalThis.setTimeout

const daily = {
  name: 'Morning digest',
  prompt: 'Summarise the day',
  agentId: 'claude' as const,
  projectId: 'r1',
  workspaceMode: 'existing' as const,
  workspaceId: WORKSPACE_ID,
  timezone: 'UTC',
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  dtstart: new Date('2026-05-12T00:00:00').getTime()
}

const refusalRow = () => ({
  type: 'assistant',
  timestamp: new Date().toISOString(),
  error: 'authentication_failed',
  isApiErrorMessage: true,
  message: { model: '<synthetic>', content: [{ type: 'text', text: 'Please run /login' }] }
})
const modelRow = () => ({
  type: 'assistant',
  timestamp: new Date().toISOString(),
  message: { model: 'claude-test', content: [{ type: 'text', text: 'Working on it' }] }
})

let account = 'dead'
let signedInAt: Record<string, number> = {}
let readAt: number | null = null
let transcript = ''
/** Rows the next run writes before its turn ends; null leaves the run going. */
let nextRun: (() => object[]) | null = null

const writeRows = (rows: object[]) =>
  writeFileSync(transcript, rows.map((row) => `${JSON.stringify(row)}\n`).join(''))

async function setup() {
  const store = await createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
  return store
}

function started(store: Store, options: Partial<AutomationServiceOptions> = {}) {
  const launch = vi.fn(async () => ({
    workspaceId: WORKSPACE_ID,
    terminalSessionId: 'tab-1',
    terminalPaneKey: 'tab-1:leaf',
    terminalPtyId: 'pty-1'
  }))
  const service = new AutomationService(store, {
    tickMs: TICK_MS,
    terminalLauncher: { launch, available: () => true },
    terminalObserver: {
      resolveRunTerminal: () => 'handle',
      observeCompletion: async (_handle, { run }) => {
        if (!nextRun || !run) {
          return await new Promise<AutomationRunCompletionObservation>(() => {})
        }
        writeRows(nextRun())
        nextRun = null
        return await withClaudeSignInRefusal(
          {
            status: 'dispatch_failed',
            blockedReason: 'agent-sign-in-prompt',
            error: 'Automation agent is blocked: agent-sign-in-prompt.'
          },
          run,
          account,
          [
            {
              agentType: 'claude',
              providerSession: { key: 'session_id', id: 's1', transcriptPath: transcript }
            } as unknown as AgentStatusIpcPayload
          ]
        )
      }
    },
    ...options
  })
  service.start()
  return { service, launch }
}

/** Ticks, then lets the pass finish its real file reads. */
async function tick(when: string): Promise<void> {
  await tickAt(at(when))
  await new Promise((resolve) => realSetTimeout(resolve, 40))
}

async function ticks(...times: string[]): Promise<void> {
  for (const time of times) {
    await tick(time)
  }
}

function switchToLiveAccount(when: string): void {
  account = 'live'
  readAt = at(when)
}

describe('catch-up of a run Claude turned away at the sign-in', () => {
  // A launch imports this on first use; loading it inside a tick would outlast the tick's wait.
  beforeAll(async () => {
    await import('./dispatch/automation-dispatch-request')
  })

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automations-sign-in-'))
    transcript = join(testState.dir, 'session.jsonl')
    vi.useFakeTimers()
    vi.setSystemTime(at('08:00:00'))
    account = 'dead'
    signedInAt = {}
    readAt = null
    nextRun = () => [refusalRow()]
    provideClaudeSignInFacts({
      activeAccountId: () => account,
      lastAuthenticatedAt: (id) => signedInAt[id] ?? null,
      activeAccountReadAt: () => readAt,
      heldPaneKeys: () => []
    })
  })

  afterEach(async () => {
    provideClaudeSignInFacts(null)
    await closeTestStores()
    vi.useRealTimers()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('starts once after a switch to a live account, also over a restart of Orca', async () => {
    let store = await setup()
    const automation = store.createAutomation(daily)
    let { service, launch } = started(store)
    await ticks('09:04:00', '09:05:00', '09:06:00', '09:07:00', '09:08:00')
    expect(launch).toHaveBeenCalledTimes(1)

    service.stop()
    await closeTestStores()
    store = await createStore()
    ;({ service, launch } = started(store))
    await tick('09:10:00')
    switchToLiveAccount('10:00:30')
    await ticks('10:01:00', '10:02:00')
    expect(launch).not.toHaveBeenCalled()
    await ticks('10:03:00', '10:04:00', '10:05:00', '10:09:00')
    expect(launch).toHaveBeenCalledTimes(1)
    const runs = store.listAutomationRuns(automation.id)
    expect(runs).toHaveLength(2)
    expect(runs[0]).toMatchObject({
      trigger: 'scheduled',
      scheduledFor: runs[1].scheduledFor,
      rerun: { sourceRunId: runs[1].id }
    })

    service.stop()
    await closeTestStores()
    store = await createStore()
    ;({ service, launch } = started(store))
    await ticks('10:20:00', '10:23:00', '10:24:00')
    expect(launch).not.toHaveBeenCalled()
    service.stop()
  })

  it('starts once after signing in again to the same account, and not on a usage reading alone', async () => {
    const store = await setup()
    store.createAutomation(daily)
    const { service, launch } = started(store)
    await tick('09:04:00')
    readAt = at('09:30:00')
    await ticks('10:00:00', '10:03:00', '10:04:00')
    expect(launch).toHaveBeenCalledTimes(1)
    signedInAt = { dead: at('10:30:00') }
    await ticks('10:31:00', '10:33:00', '10:34:00', '10:38:00')
    expect(launch).toHaveBeenCalledTimes(2)
    service.stop()
  })

  it.each([
    ['before the refusal', () => [modelRow(), refusalRow()], null],
    ['after the pane was continued', () => [refusalRow()], () => [refusalRow(), modelRow()]],
    ['maybe: the transcript does not read', () => [refusalRow()], () => ['{torn' as never]]
  ])('never starts again a run whose model was called %s', async (_name, rows, later) => {
    const store = await setup()
    store.createAutomation(daily)
    const { service, launch } = started(store)
    nextRun = rows
    await tick('09:04:00')
    if (later) {
      const next = later()
      if (typeof next[0] === 'string') {
        writeFileSync(transcript, next[0])
      } else {
        writeRows(next)
      }
    }
    switchToLiveAccount('10:00:30')
    await ticks('10:01:00', '10:03:00', '10:04:00', '10:09:00')
    expect(launch).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it('does not run a precheck that already passed a second time', async () => {
    const store = await setup()
    runPrecheck.mockClear()
    store.createAutomation({ ...daily, precheck: { command: 'claim-one', timeoutSeconds: 5 } })
    const { service, launch } = started(store)
    await tick('09:04:00')
    switchToLiveAccount('10:00:30')
    await ticks('10:01:00', '10:03:00', '10:04:00')
    expect(launch).toHaveBeenCalledTimes(2)
    expect(runPrecheck).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it.each([
    ['command', { precheck: { command: 'claim-two', timeoutSeconds: 5 } }],
    ['workspace', { workspaceId: 'r1::/repo-2' }]
  ])('leaves the run to the owner when its %s changed after the precheck', async (_name, edit) => {
    const store = await setup()
    runPrecheck.mockClear()
    const automation = store.createAutomation({
      ...daily,
      precheck: { command: 'claim-one', timeoutSeconds: 5 }
    })
    const { service, launch } = started(store)
    await tick('09:04:00')
    store.updateAutomation(automation.id, edit)
    switchToLiveAccount('10:00:30')
    await ticks('10:01:00', '10:03:00', '10:04:00')
    expect(launch).toHaveBeenCalledTimes(1)
    expect(runPrecheck).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it('keeps a one-time automation until its catch-up has run', async () => {
    const store = await setup()
    const automation = store.createAutomation(daily)
    // Only a bot's wait can be made now; one saved earlier for a terminal still runs.
    const listed = store.listAutomations.bind(store)
    vi.spyOn(store, 'listAutomations').mockImplementation(() =>
      listed().map((entry) => ({ ...entry, once: { by: at('09:00:00') } }))
    )
    const { service, launch } = started(store)
    const remove = vi.fn(async (id: string) => store.deleteAutomation(id))
    service.once = { expire: async () => {}, remove }
    await ticks('09:04:00', '09:05:00', '09:30:00')
    expect(launch).toHaveBeenCalledTimes(1)
    expect(remove).not.toHaveBeenCalled()

    switchToLiveAccount('10:00:30')
    await ticks('10:01:00', '10:03:00')
    expect(launch).toHaveBeenCalledTimes(2)
    await tick('10:04:00')
    expect(remove).not.toHaveBeenCalled()

    const catchUp = store.listAutomationRuns(automation.id)[0]
    await service.markDispatchResult({ runId: catchUp.id, status: 'completed' })
    await tick('10:05:00')
    expect(remove).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it('stays owed while the sign-in is dead, and when the next account turns the catch-up away too', async () => {
    const store = await setup()
    store.createAutomation(daily)
    const { service, launch } = started(store)
    await tick('09:04:00')
    // Switched, but the only reading of the new account is older than the refusal.
    switchToLiveAccount('08:30:00')
    await ticks('10:01:00', '10:03:00', '10:04:00')
    expect(launch).toHaveBeenCalledTimes(1)

    readAt = at('10:10:00')
    nextRun = () => [refusalRow()]
    await ticks('10:11:00', '10:13:00', '10:14:00', '10:20:00')
    expect(launch).toHaveBeenCalledTimes(2)

    signedInAt = { live: at('10:30:00') }
    readAt = at('10:31:00')
    await ticks('10:32:00', '10:34:00', '10:35:00', '10:40:00')
    expect(launch).toHaveBeenCalledTimes(3)
    service.stop()
  })

  it.each([
    ['local', true],
    ['ssh', false]
  ] as const)('a run completed on a %s host proves the sign-in here: %s', (host, proven) => {
    const ids = claudeAutomationIdsSignedInHere([
      { id: 'other', agentId: 'claude', executionTargetType: host }
    ])
    const done = { automationId: 'other', status: 'completed', launchedAt: 2 } as AutomationRun
    expect(
      claudeSignInRestored({ accountId: 'dead', at: 1 }, [done], ids, claudeSignInFacts()!)
    ).toBe(proven)
  })

  it('waits while the guard still leads the pane, and takes the next scheduled run as the catch-up', async () => {
    const store = await setup()
    store.createAutomation(daily)
    const { service, launch } = started(store, { releaseSignInPane: async () => 'wait' })
    await tick('09:04:00')
    switchToLiveAccount('10:00:30')
    await ticks('10:01:00', '10:03:00', '10:04:00')
    expect(launch).toHaveBeenCalledTimes(1)
    service.stop()

    vi.setSystemTime(new Date('2026-05-14T08:49:00').getTime())
    const next = started(store)
    for (const time of ['08:50', '08:53', '08:56', '09:04', '09:07', '09:10']) {
      await tickAt(`2026-05-14T${time}:00`)
      await new Promise((resolve) => realSetTimeout(resolve, 40))
    }
    expect(next.launch).toHaveBeenCalledTimes(1)
    next.service.stop()
  })

  it('owes every refused event its own run, and a manual try refused too pays nothing', () => {
    const run = (id: string, createdAt: number, trigger: string, key?: string) =>
      ({
        id,
        createdAt,
        trigger,
        status: 'dispatch_failed',
        signInRefusal: { accountId: 'dead', at: createdAt, transcriptPath: transcript },
        ...(key ? { event: { key } } : {})
      }) as unknown as AutomationRun
    const automation = { ...daily, id: 'a1', enabled: true } as unknown as Automation
    const owed = (...runs: AutomationRun[]) =>
      openClaudeSignInDebts(automation, runs, 100).map((entry) => entry.id)

    expect(owed(run('e1', 1, 'event', 'k1'), run('e2', 2, 'event', 'k2'))).toEqual(['e1', 'e2'])
    expect(owed(run('e1', 1, 'event', 'k1'), run('e3', 3, 'event', 'k1'))).toEqual(['e3'])
    expect(owed(run('s1', 1, 'scheduled'), run('s2', 2, 'scheduled'))).toEqual(['s2'])
    expect(owed(run('s1', 1, 'scheduled'), run('m1', 2, 'manual'))).toEqual(['s1'])
    expect(
      owed(run('s1', 1, 'scheduled'), { ...run('m1', 2, 'manual'), signInRefusal: undefined })
    ).toEqual([])
    const rerunOf = (source: string) => ({
      ...run('m2', 3, 'manual'),
      signInRefusal: undefined,
      rerun: { sourceRunId: source, originalRunId: source }
    })
    expect(owed(run('s1', 1, 'scheduled'), rerunOf('older'))).toEqual(['s1'])
    expect(owed(run('s1', 1, 'scheduled'), rerunOf('s1'))).toEqual([])
  })
})
