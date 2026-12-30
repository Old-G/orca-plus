// Shared by oge-actions.test.ts and oge-shipped.test.ts: import it first, it registers the mocks.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { hqIntakeBellItem, hqIntakePrompt, readHqIntake } from '../../shared/hq-slack-intake'
import type { HqIntake, HqIntakeSelection } from '../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../shared/pulse-types'
import type { Store } from '../persistence/loading-store/store'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { PULSE_METHODS } from '../runtime/rpc/methods/pulse'
import { RuntimePulseCommands } from '../runtime/runtime-pulse-commands'
import { bindIncomingHold } from './hq-incoming-hold'
import type * as HqRouterGuard from './hq-router-guard'
import { capture } from './hq-legacy-route-host.test-fixture'
import { watchOgeView, type OgeViewWatch } from './oge-view-source'
import { registerHqSlackIntake } from './register-hq-slack-intake'
import { noClientBrowserPages } from '../runtime/rpc/testing/no-client-browser-pages.test-fixtures'

const ipc = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const page = vi.hoisted(() => ({ mainFrame: {} }))
// The code behind the switch stays tested; oge-shipped.test.ts takes the switch as it ships.
const folds = vi.hoisted(() => ({ on: true }))
vi.mock('./oge-folds', () => ({
  get OGE_FOLDS() {
    return folds.on
  }
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', on: () => {} },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (name: string, run: (...args: unknown[]) => unknown) => void ipc.set(name, run),
    on: () => {}
  },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => '/tmp' })
}))
// The chat host is a fake that keeps what it is given: nothing leaves this process.
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', async () =>
  (await import('./hq-legacy-route-host.test-fixture')).registryMock()
)
vi.mock('./hq-background-chat', async () => ({
  ...(await import('./hq-legacy-route-host.test-fixture')).backgroundChatMock
}))
vi.mock('./hq-slack-intake-watch', () => ({
  HQ_SLACK_INTAKE_POLL_MS: 30_000,
  startHqSlackIntake: () => {},
  hqIntakeOwnerPushes: () => undefined
}))
vi.mock('./hq-slack-voice', () => ({ startHqSlackVoice: () => {} }))
vi.mock('./register-hq-router', () => ({
  hqRouterIntakeDeps: () => ({}),
  registerHqRouterLink: () => {}
}))
vi.mock('../ipc/ui', () => ({ isFullTrustUIRendererMainFrame: () => true }))
vi.mock('../window/app-window-registry', () => ({ mainWindowWebContents: () => page }))
// The room check itself is hq-router-room.test.ts; here `away` is a chat and 1600000000 a thread of another room.
vi.mock('./hq-router-guard', async (original) => ({
  ...(await original<typeof HqRouterGuard>()),
  hqRouterAdmission: async (...args: unknown[]) =>
    (args[4] === 'away' && args[6] !== true) ||
    (Object(args[2]).threadTs === '1600000000.000100' && args[4] !== 'c1') ||
    (Object(args[2]).threadTs === '1500000000.000100' && args[5] === 'repo') ||
    (Object(args[2]).threadTs === '1600000000.000100' && args[6] !== true)
      ? null
      : {
          source: {
            projectOfRepo: new Map([
              ['repo', 'exporter'],
              ['repo2', 'store']
            ])
          },
          scope: 'scope',
          room: 'work',
          current: () => true
        }
}))

export let dir: string
let file: string
export let db: PulseDb
export let commands: RuntimePulseCommands
export let watch: OgeViewWatch
let engine: 'orca' | 'oge'
export const repo = { id: 'repo', path: '/repo', connectionId: null as string | null }
/** A second project: `store`. */
export const repo2 = { id: 'repo2', path: '/repo2', connectionId: null as string | null }
/** The chat tabs the window has saved, by worktree. */
export const tabs: Record<string, { id: string; contentType: string; entityId: string }[]> = {}
/** The handlers of a new process over the same database. */
export let restart: () => void
export let phone: (method: string, params: unknown) => Promise<unknown>

export function add(n: number, over: Partial<HqIntake> = {}): string {
  const { replaces: _replaces, ...input } = hqIntakeBellItem({
    channel: 'D1',
    ts: `${1_800_000_000 + n}.000100`,
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'U1',
    venue: 'dm',
    text: `message ${n}`,
    links: [],
    files: [],
    permalink: `https://acme.slack.com/archives/D1/p${1_800_000_000 + n}000100`,
    at: n,
    via: 'mention',
    directRequest: true,
    repoId: null,
    project: null,
    summary: `message ${n}`,
    ...over
  })
  return db.addInboxItem(input).record.id
}
export async function oge(
  ids: string[],
  hint: object = { trust: 'exact', chat: 'c1', name: 'store' }
) {
  const [head] = ids
  await writeFile(
    file,
    JSON.stringify({
      v: 1,
      at: Date.now(),
      goodAt: Date.now(),
      hints: { [head]: hint },
      talks: [{ id: 'talk:1', cards: ids }]
    })
  )
  await watch.check()
}
export const oldRoute: NonNullable<HqIntake['route']> = {
  target: 'c-old',
  targetTitle: 'store/old',
  repoId: null,
  project: null,
  level: 'worker',
  how: 'model',
  why: 'the model chose it',
  auto: false,
  alternatives: [],
  confidence: 0.6,
  model: null
}
export const closeChat = (): unknown =>
  db.noteSessions([
    {
      sessionId: 'c1',
      address: null,
      agent: 'claude',
      worktreeId: null,
      workspace: 'work',
      project: null,
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      state: 'closed',
      at: 1
    }
  ])
export const shown = async (): Promise<PulseInboxItem> => (await commands.pulseReadInbox(false))[0]
export const chosenOf = (item: PulseInboxItem): HqIntakeSelection => ({
  id: item.id,
  refId: item.refId
})
export const call = (name: string, ...args: unknown[]) =>
  Promise.resolve(ipc.get(name)!({ sender: page, senderFrame: page.mainFrame }, ...args))
export const promptOf = (item: PulseInboxItem) =>
  hqIntakePrompt(readHqIntake(item.refId)!, { projectName: null, note: '' })
export const send = (item: PulseInboxItem, chat = 'c1', over: Partial<HqIntakeSelection> = {}) =>
  call('hqIntake:sendToSession', chat, promptOf(item), { ...chosenOf(item), ...over })
export const close = (item: PulseInboxItem, action: string, chat: string | null = null) =>
  call('hqIntake:close', item.id, action, 'Handled', chat, item.refId)
export const later = (item: PulseInboxItem) => call('hqIntake:later', item.id, null, '', item.refId)
export const open = () => db.listInbox().map((row) => row.id)
export const actionOf = (id: string) => db.getInboxItem(id)?.doneAction
const log = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test reads the file's own handle.
  (db as unknown as { core: { db: { prepare(sql: string): { all(): unknown[] } } } }).core.db
    .prepare(
      'SELECT engine, fallback_why AS why, orca_target AS orca, oge_target AS oge, oge_trust AS trust, ' +
        'fold_size AS size, action, chosen FROM router_engine_log ORDER BY id'
    )
    .all()
    .map((row) => ({ ...Object(row) }))
/** The row is written just after the action answers. */
export const logged = (size: number) =>
  vi.waitFor(() => {
    expect(log()).toHaveLength(size)
    return log()
  })

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oge-actions-'))
  file = join(dir, 'hints.json')
  db = new PulseDb(':memory:')
  commands = new RuntimePulseCommands(() => db)
  bindIncomingHold({
    active: () => false,
    held: db.intake.reviews.held,
    item: db.intake.reviews.item
  })
  folds.on = true
  engine = 'oge'
  watch = watchOgeView(
    () => ({ hqRouterEngine: engine }),
    () => {},
    file
  )
  await watch.check()
  capture.sent = 'accepted'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pulse commands are all these handlers read of the runtime.
  const runtime = Object.assign(commands, {
    parts: {
      events: { subscriptions: { getRegistrationVersion: () => 0 } },
      host: { getRuntimeId: () => 'runtime-test' },
      browser: noClientBrowserPages
    }
  }) as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settings and one repo are all they read of the store.
  const store = {
    getSettings: () => ({ hqPath: dir }),
    getRepo: (id?: string) => (id === 'repo2' ? repo2 : repo),
    getWorkspaceSession: () => ({ unifiedTabs: tabs })
  } as unknown as Store
  restart = () => {
    ipc.clear()
    registerHqSlackIntake(store, runtime, {} as never)
  }
  restart()
  const dispatcher = new RpcDispatcher({ runtime, methods: PULSE_METHODS })
  phone = async (method, params) => {
    const response = await dispatcher.dispatch({ id: '1', authToken: '', method, params })
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }
})
afterEach(async () => {
  watch.stop()
  bindIncomingHold(undefined)
  capture.sent = null
  capture.launchFails = false
  capture.launchGate = null
  capture.mode = 'auto'
  capture.hostTabs.clear()
  capture.launched.length = 0
  capture.checkpoint = () => {}
  Object.assign(repo, { path: '/repo', connectionId: null })
  repo2.connectionId = null
  Object.keys(tabs).forEach((tree) => delete tabs[tree])
  capture.settlement = 'accepted'
  capture.receipt = null
  capture.committed.length = 0
  capture.sessions.length = 0
  db.close()
  await rm(dir, { recursive: true, force: true })
})

export const comment = (n: number, channel: 'gitlab' | 'clickup'): string =>
  add(n, {
    channel,
    ts: channel === 'gitlab' ? `note:${n}` : `comment:${n}`,
    author: 'Ann',
    authorSlackId: null,
    authorId: 'ann',
    venue: 'channel',
    via: undefined,
    directRequest: undefined,
    sourceAccount: 'acme',
    permalink: linkOf(n, channel)
  })
export const linkOf = (n: number, channel: 'gitlab' | 'clickup'): string =>
  channel === 'gitlab'
    ? `https://gitlab.com/acme/app/-/merge_requests/7#note_${n}`
    : `https://app.clickup.com/t/abc?comment=${n}`

export const slackRows = () => [
  add(1, { text: 'please rotate the staging key today' }),
  add(2, { text: 'and send Acme the new invoice please' })
]
export const slackKept = 'please rotate the staging key today'

export const setEngine = (next: 'orca' | 'oge'): void => {
  engine = next
}
export const setFolds = (on: boolean): void => {
  folds.on = on
}
