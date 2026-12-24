import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hqJoinDm } from '../../shared/hq-dm-burst-parts'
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
import type * as OgeFolds from './oge-folds'
import { watchOgeView, type OgeViewWatch } from './oge-view-source'
import { registerHqSlackIntake } from './register-hq-slack-intake'

const ipc = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const page = vi.hoisted(() => ({ mainFrame: {} }))
// The code behind the switch stays tested; the tests under `shipped` take the switch as it ships.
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
    (Object(args[2]).threadTs === '1600000000.000100' && args[6] !== true)
      ? null
      : { source: {}, scope: 'scope', room: 'work', current: () => true }
}))

let dir: string
let file: string
let db: PulseDb
let commands: RuntimePulseCommands
let watch: OgeViewWatch
let engine: 'orca' | 'oge'
let phone: (method: string, params: unknown) => Promise<unknown>

function add(n: number, over: Partial<HqIntake> = {}): string {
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
async function oge(ids: string[], hint: object = { trust: 'exact', chat: 'c1', name: 'store' }) {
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
const oldRoute: NonNullable<HqIntake['route']> = {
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
const closeChat = (): unknown =>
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
const shown = async (): Promise<PulseInboxItem> => (await commands.pulseReadInbox(false))[0]
const chosenOf = (item: PulseInboxItem): HqIntakeSelection => ({ id: item.id, refId: item.refId })
const call = (name: string, ...args: unknown[]) =>
  Promise.resolve(ipc.get(name)!({ sender: page, senderFrame: page.mainFrame }, ...args))
const promptOf = (item: PulseInboxItem) =>
  hqIntakePrompt(readHqIntake(item.refId)!, { projectName: null, note: '' })
const send = (item: PulseInboxItem, chat = 'c1', over: Partial<HqIntakeSelection> = {}) =>
  call('hqIntake:sendToSession', chat, promptOf(item), { ...chosenOf(item), ...over })
const close = (item: PulseInboxItem, action: string, chat: string | null = null) =>
  call('hqIntake:close', item.id, action, 'Handled', chat, item.refId)
const later = (item: PulseInboxItem) => call('hqIntake:later', item.id, null, '', item.refId)
const open = () => db.listInbox().map((row) => row.id)
const actionOf = (id: string) => db.getInboxItem(id)?.doneAction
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
const logged = (size: number) =>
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
    getRuntimeId: () => 'runtime-test',
    getSubscriptionRegistrationVersion: () => 0
  }) as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settings and one repo are all they read of the store.
  const store = {
    getSettings: () => ({ hqPath: '/hq' }),
    getRepo: () => ({ id: 'repo', path: '/repo' })
  } as unknown as Store
  ipc.clear()
  registerHqSlackIntake(store, runtime, {} as never)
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
  capture.settlement = 'accepted'
  capture.receipt = null
  capture.committed.length = 0
  capture.sessions.length = 0
  db.close()
  await rm(dir, { recursive: true, force: true })
})

it('a send from a folded card carries the text of every line', async () => {
  const ids = [add(1), add(2, { threadTs: '1700000000.000100' }), add(3)]
  await oge(ids)
  const card = await shown()
  // As the page writes it when the head has a thread: the thread's lines in place of the card's words.
  const thread = hqIntakePrompt(
    { ...readHqIntake(card.refId)!, text: 'You: hello\nAnn: message 1', wholeThread: true },
    { projectName: null, note: '' }
  )
  expect(await call('hqIntake:sendToSession', 'c1', thread, chosenOf(card))).toMatchObject({
    ok: true
  })
  expect(capture.sessions).toEqual(['c1'])
  const [said] = capture.committed
  // The thread the page read may be cut: each row is named, also the one the thread belongs to.
  for (const n of [1, 2, 3]) {
    expect(said).toContain(
      `Ann: message ${n}\n(https://acme.slack.com/archives/D1/p180000000${n}000100)`
    )
  }
  expect(said).toMatch(/"""\nYou: hello[^"]*message 3[^"]*\n"""/)
  expect(ids.map(actionOf)).toEqual(['sent', 'sent', 'sent'])
})

it('a new chat from a folded card gets every line and every line closes', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  capture.worktree = 'repo::/repo'
  const card = await shown()
  const started = await call('hqIntake:prepareStart', 'repo::/repo', promptOf(card), chosenOf(card))
  expect(started).toMatchObject({ sessionId: 'new' })
  expect(capture.committed[0]).toContain('message 1\nmessage 2')
  await close(card, 'sent', 'new')
  expect(open()).toEqual([])
  expect(await logged(1)).toMatchObject([{ action: 'start', chosen: 'new', size: 2 }])
})

it('a chat that has the first message still gets the ones folded under it', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  vi.spyOn(commands.pulseRouter(), 'sends').mockImplementation(() => [])
  const router = commands.pulseRouter()
  vi.spyOn(commands, 'pulseRouter').mockReturnValue({
    ...router,
    sends: (key: string) =>
      key.endsWith('1800000001.000100')
        ? [{ chat: 'c1', at: 1, refusedAt: null } as ReturnType<typeof router.sends>[number]]
        : []
  })
  expect(await send(await shown())).toMatchObject({ ok: true })
  expect(capture.committed[0]).toContain('message 2')
})

it('a skip from a folded card closes every line', async () => {
  const ids = [add(1), add(2), add(3)]
  await oge(ids)
  await close(await shown(), 'skipped')
  expect(ids.map(actionOf)).toEqual(['skipped', 'skipped', 'skipped'])
})

it('a folded card whose line changed is refused and nothing closes', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const card = await shown()
  const row = db.getInboxItem(ids[1])!
  const grown = hqIntakeBellItem({ ...readHqIntake(row.refId)!, text: 'message 2, and not that' })
  db.setInboxCard(ids[1], { title: grown.title, body: null, refId: grown.refId ?? null })
  const refused = async () => {
    expect(await send(card)).toEqual({ ok: false, reason: 'gone' })
    await expect(close(card, 'skipped')).rejects.toThrow(/request changed/)
    await expect(
      phone('pulse.markInboxDone', { id: card.id, action: 'done', confirmedRef: card.refId })
    ).rejects.toThrow(/request changed/)
    expect(await later(card)).toMatchObject({ ok: false })
  }
  await refused()
  expect(open().sort()).toEqual([...ids].sort())
  db.markInboxDone(ids[1], 'done')
  await refused()
  expect(open()).toEqual([ids[0]])
  expect(capture.committed).toEqual([])
  expect(db.listWaitings({})).toEqual([])
})

it('a card pressed after a restart is refused, not closed by its first line', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const card = await shown()
  engine = 'orca'
  await commands.pulseReadInbox(false)
  engine = 'oge'
  // What a restart leaves: the page still holds the folded card, main has no memory of it.
  const lost = {
    ...card,
    refId: JSON.stringify({ ...JSON.parse(card.refId!), summary: 'other words' })
  }
  await expect(close(lost, 'skipped')).rejects.toThrow(/request changed/)
  await expect(
    phone('pulse.markInboxDone', { id: card.id, action: 'done', confirmedRef: lost.refId })
  ).rejects.toThrow(/request changed/)
  expect(open()).toHaveLength(2)
  // Read names no card: only the row itself.
  commands.pulseMarkInboxRead(card.id)
  expect(ids.map((id) => db.getInboxItem(id)!.readAt !== null)).toEqual([true, false])
})

it('a second press sends nothing twice', async () => {
  const channel = { channel: 'C1', venue: 'channel', directRequest: undefined } as const
  const ids = [add(1, channel), add(2, channel)]
  await oge(ids)
  const card = await shown()
  expect(card.engine?.members).toHaveLength(2)
  await Promise.all([send(card), send(card)])
  expect(await send(card)).toMatchObject({ ok: false })
  expect(ids.map(actionOf)).toEqual(['sent', 'sent'])
  await close(card, 'sent', 'c1')
  expect(capture.committed).toHaveLength(1)
  expect(open()).toEqual([])
})

it('a send still under way is only asked about, then closes every line', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const card = await shown()
  capture.sent = null
  capture.settlement = 'pending'
  expect(await send(card)).toMatchObject({ ok: false, intakeStatus: 'pending' })
  expect(open()).toHaveLength(2)
  expect(await send(card, 'c2')).toMatchObject({ ok: false })
  capture.settlement = 'accepted'
  expect(await send(card, 'c1', { check: true })).toMatchObject({ ok: true })
  expect(capture.committed).toHaveLength(1)
  expect(ids.map(actionOf)).toEqual(['sent', 'sent'])
})

it("OGE's address in another room is refused, the owner's own pick is not", async () => {
  const ids = [add(1), add(2)]
  await oge(ids, { trust: 'hint', chat: 'away', name: 'other' })
  const card = await shown()
  expect(await send(card, 'away')).toEqual({ ok: false, reason: 'no-chat' })
  expect(capture.committed).toEqual([])
  expect(open()).toHaveLength(2)
  expect(await send(card, 'away', { note: '' })).toMatchObject({ ok: true })
})

it('a line from a thread of another room stops the whole card, for a chat and for a new one', async () => {
  const ids = [add(1), add(2, { threadTs: '1600000000.000100' })]
  await oge(ids)
  capture.worktree = 'repo::/repo'
  const card = await shown()
  expect(card.engine?.members).toHaveLength(2)
  expect(await send(card)).toEqual({ ok: false, reason: 'no-chat' })
  expect(
    await call('hqIntake:prepareStart', 'repo::/repo', promptOf(card), chosenOf(card))
  ).toBeNull()
  expect(capture.committed).toEqual([])
  expect(open()).toHaveLength(2)
  // His own pick of the same chat is his to make.
  expect(await send(card, 'c1', { note: '' })).toMatchObject({ ok: true })
})

it('equal words in two threads reach the chat and the note as two messages', async () => {
  const yes = { text: 'yes, ship it' }
  const ids = [
    add(1, { ...yes, threadTs: '1700000000.000100' }),
    add(2, { ...yes, threadTs: '1700000005.000100' })
  ]
  await oge([ids[0]])
  await later(await shown())
  await oge(ids)
  const card = await shown()
  await later(card)
  expect(db.listWaitings({ status: 'open' })).toHaveLength(2)
  const thread = hqIntakePrompt(
    { ...readHqIntake(card.refId)!, text: 'You: ship?\nAnn: yes, ship it', wholeThread: true },
    { projectName: null, note: '' }
  )
  await call('hqIntake:sendToSession', 'c1', thread, chosenOf(card))
  expect(capture.committed[0].match(/yes, ship it/g)).toHaveLength(3)
  expect(capture.committed[0]).toContain('/D1/p1800000002000100')
})

it('a card on screen acts on the lines it showed, not on one that joined since', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const old = await shown()
  const late = add(3)
  await oge([...ids, late])
  expect((await shown()).engine?.members).toHaveLength(3)
  await later(old)
  expect(db.getInboxItem(late)!.readAt).toBeNull()
  expect(db.listWaitings({ status: 'open' })).toHaveLength(1)
  commands.pulseMarkInboxRead(old.id, old.refId)
  expect(db.getInboxItem(late)!.readAt).toBeNull()
  commands.pulseMarkSeenInboxDone(old.id, 'done', old.refId)
  expect(open()).toEqual([late])
})

it('the phone acts on a folded card as the Mac does', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const [card] = (await phone('pulse.listInbox', {})) as PulseInboxItem[]
  const late = add(3)
  await oge([...ids, late])
  expect(commands.pulseListSeenInbox()[0].engine?.members).toHaveLength(3)
  await phone('pulse.markInboxRead', { id: card.id, confirmedRef: card.refId })
  const read = [...ids, late].map((id) => db.getInboxItem(id)!.readAt !== null)
  expect(read).toEqual([true, true, false])
  await phone('pulse.markInboxDone', { id: card.id, action: 'done', confirmedRef: card.refId })
  expect([...ids, late].map(actionOf)).toEqual(['done', 'done', null])
  expect(open()).toEqual([late])
})

it('Later keeps every line in one note and a line that came after it in its own', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const card = await shown()
  await later(card)
  const late = add(3)
  await oge([...ids, late])
  const grown = await shown()
  await later(grown)
  await later(grown)
  const details = db.listWaitings({ status: 'open' }).map((note) => note.detail ?? '')
  expect(details).toHaveLength(2)
  expect(details.filter((detail) => detail.includes('\nmessage 1\nmessage 2\n'))).toHaveLength(1)
  expect(details.filter((detail) => detail.endsWith('\nmessage 3'))).toHaveLength(1)
})

/** What the collector does with a reply that joins a row: the same link, one more id. */
function grow(id: string, n: number, text: string): void {
  const intake = readHqIntake(db.getInboxItem(id)!.refId)!
  const grown = hqIntakeBellItem({
    ...intake,
    text: `${intake.text}\n${text}`,
    more: [...(intake.more ?? []), `${1_800_000_000 + n}.000100`]
  })
  db.setInboxCard(id, { title: grown.title, body: null, refId: grown.refId ?? null })
}

it('Later again keeps what joined a saved line, and a send closes every note of it', async () => {
  const channel = { channel: 'C1', venue: 'channel', directRequest: undefined } as const
  const ids = [add(1, channel), add(2, channel)]
  await oge(ids)
  await later(await shown())
  grow(ids[1], 3, 'and this')
  await later(await shown())
  await later(await shown())
  const notes = () => db.listWaitings({ status: 'open' }).map((note) => note.detail ?? '')
  expect(notes()).toHaveLength(2)
  expect(notes().filter((detail) => detail.includes('and this'))).toHaveLength(1)
  grow(ids[1], 4, 'and that')
  await later(await shown())
  expect(notes()).toHaveLength(3)
  await close(await shown(), 'skipped')
  expect(notes()).toEqual([])
})

it('a single card that grew after it was shown is refused, and stays unread', async () => {
  const id = add(1, { channel: 'C1', venue: 'channel', directRequest: undefined })
  for (const hinted of [true, false]) {
    await oge(hinted ? [id] : ['other'])
    const card = await shown()
    expect(!!card.engine).toBe(hinted)
    grow(id, hinted ? 2 : 3, 'and this')
    expect(await later(card)).toMatchObject({ ok: false })
    await expect(close(card, 'skipped')).rejects.toThrow(/request changed/)
    expect(() => commands.pulseMarkSeenInboxDone(id, 'done', card.refId)).toThrow(/request changed/)
    commands.pulseMarkInboxRead(id, card.refId)
    expect(db.getInboxItem(id)).toMatchObject({ readAt: null, doneAt: null })
  }
})

it('a card shown by OGE that grew is refused also after the switch back to Old', async () => {
  const id = add(1)
  for (const hinted of [true, false]) {
    engine = 'oge'
    await oge(hinted ? [id] : ['other'])
    const card = await shown()
    grow(id, hinted ? 2 : 3, 'and this')
    engine = 'orca'
    await watch.check()
    const done = { id, action: 'done', confirmedRef: card.refId }
    await expect(phone('pulse.markInboxDone', done)).rejects.toThrow(/request changed/)
    await expect(close(card, 'skipped')).rejects.toThrow(/request changed/)
    expect(await later(card)).toMatchObject({ ok: false })
    expect(open()).toEqual([id])
  }
  await close(await shown(), 'skipped')
  expect(open()).toEqual([])
})

it('with the old router every action is what it was', async () => {
  const ids = [add(1), add(2), add(3), add(4)]
  await oge(ids)
  engine = 'orca'
  const rows = await commands.pulseReadInbox(false)
  const row = (id: string) => rows.find((item) => item.id === id)!
  expect(rows).toEqual(db.listInbox())
  await phone('pulse.markInboxRead', { id: ids[0] })
  expect(db.listInbox().filter((item) => item.readAt !== null)).toHaveLength(1)
  const prompt = promptOf(row(ids[0]))
  expect(await send(row(ids[0]), 'away')).toMatchObject({ ok: true })
  expect(capture.committed).toEqual([prompt])
  await close(row(ids[0]), 'sent', 'away')
  await close(row(ids[1]), 'skipped')
  await phone('pulse.markInboxDone', { id: ids[2], action: 'done' })
  expect(ids.map(actionOf)).toEqual(['sent', 'skipped', 'done', null])
  expect(open()).toEqual([ids[3]])
})

it('each action records who decided', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const folded = await shown()
  await later(folded)
  await logged(1)
  await send(folded)
  await close(folded, 'sent', 'c1')
  await logged(2)
  const unknown = add(3)
  await oge([unknown], { trust: 'sort', chat: null, name: null })
  await close(await shown(), 'skipped')
  await logged(3)
  const quiet = add(4)
  await close(await shown(), 'skipped')
  await logged(4)
  engine = 'orca'
  const old = add(5)
  await oge([old])
  await shown()
  await phone('pulse.markInboxDone', { id: old, action: 'done' })
  expect(actionOf(quiet)).toBe('skipped')
  const by = { engine: 'oge', why: null, orca: null, oge: 'c1', trust: 'exact', size: 2 }
  const alone = { engine: 'orca', orca: null, oge: null, trust: null, size: 1, chosen: null }
  expect(await logged(5)).toEqual([
    { ...by, action: 'later', chosen: null },
    { ...by, action: 'send', chosen: 'c1' },
    { ...alone, why: 'sort', trust: 'sort', action: 'skip' },
    { ...alone, why: 'no-answer', action: 'skip' },
    { ...alone, why: null, oge: 'c1', trust: 'exact', action: 'done' }
  ])
})

const comment = (n: number, channel: 'gitlab' | 'clickup'): string =>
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
const linkOf = (n: number, channel: 'gitlab' | 'clickup'): string =>
  channel === 'gitlab'
    ? `https://gitlab.com/acme/app/-/merge_requests/7#note_${n}`
    : `https://app.clickup.com/t/abc?comment=${n}`

it.each(['gitlab', 'clickup'] as const)(
  'a folded external card sends every link: %s',
  async (channel) => {
    // The second link starts with the first one: it must not pass for it.
    const ids = [comment(12, channel), comment(1, channel), comment(123, channel)]
    await oge(ids)
    const card = await shown()
    expect(card.engine?.members).toHaveLength(3)
    expect(await send(card)).toMatchObject({ ok: true })
    expect(capture.sessions).toEqual(['c1'])
    const said = capture.committed[0].split(/[\s()]+/)
    for (const n of [12, 1, 123]) {
      expect(said).toContain(linkOf(n, channel))
    }
    expect(ids.map(actionOf)).toEqual(['sent', 'sent', 'sent'])
    // The window's own close of the card it sent, and a second press.
    await close(card, 'sent', 'c1')
    expect(await send(card)).toMatchObject({ ok: false })
    expect(capture.committed).toHaveLength(1)
    expect(await logged(1)).toMatchObject([{ action: 'send', chosen: 'c1', size: 3 }])
  }
)

it.each(['gitlab', 'clickup'] as const)(
  'a new chat from a folded external card gets every link: %s',
  async (channel) => {
    const ids = [comment(1, channel), comment(2, channel)]
    await oge(ids)
    capture.worktree = 'repo::/repo'
    const card = await shown()
    expect(
      await call('hqIntake:prepareStart', 'repo::/repo', promptOf(card), chosenOf(card))
    ).toMatchObject({ sessionId: 'new' })
    expect(capture.committed[0]).toContain(linkOf(2, channel))
    expect(ids.map(actionOf)).toEqual(['sent', 'sent'])
  }
)

it.each(['gitlab', 'clickup'] as const)(
  'a folded external card closes every line, and none when one changed: %s',
  async (channel) => {
    const ids = [comment(1, channel), comment(2, channel)]
    await oge(ids)
    const card = await shown()
    const row = db.getInboxItem(ids[1])!
    const intake = readHqIntake(row.refId)!
    const write = (text: string) =>
      db.setInboxCard(ids[1], {
        title: row.title,
        body: null,
        refId: JSON.stringify({ ...intake, text })
      })
    write('edited')
    expect(await send(card)).toEqual({ ok: false, reason: 'gone' })
    await expect(close(card, 'skipped')).rejects.toThrow(/request changed/)
    expect(open()).toHaveLength(2)
    expect(capture.committed).toEqual([])
    write(intake.text)
    await close(card, 'skipped')
    expect(ids.map(actionOf)).toEqual(['skipped', 'skipped'])
  }
)

it.each(['gitlab', 'clickup'] as const)(
  'words the owner had before him still go with every link: %s',
  async (channel) => {
    const ids = [comment(12, channel), comment(1, channel)]
    await oge(ids)
    capture.worktree = 'repo::/repo'
    const card = await shown()
    const own = promptOf(card)
      .replaceAll(linkOf(12, channel), '')
      .replaceAll(linkOf(1, channel), '')
    await call('hqIntake:sendToSession', 'c1', own, { ...chosenOf(card), text: 'my words' })
    const said = capture.committed[0].split(/[\s()]+/)
    expect(said).toContain(linkOf(12, channel))
    expect(said).toContain(linkOf(1, channel))
    expect(ids.map(actionOf)).toEqual(['sent', 'sent'])
  }
)

it.each([
  ['a folded card that grew', [1, 2], [1, 2, 3], [3]],
  ['a single card that was folded', [1], [1, 2], [2]],
  ['a fold that fell apart', [1, 2], [1], []]
])('a GitLab line waiting in one chat never goes to a second: %s', async (_, first, then, left) => {
  const ids = [comment(1, 'gitlab'), comment(2, 'gitlab'), comment(3, 'gitlab')]
  const some = (which: number[]) => which.map((n) => ids[n - 1])
  const cardOne = async () =>
    (await commands.pulseReadInbox(false)).find((item) => item.id === ids[0])!
  capture.worktree = 'repo::/repo'
  capture.sent = null
  capture.settlement = 'pending'
  await oge(some(first))
  expect(await send(await cardOne())).toMatchObject({ intakeStatus: 'pending', waitingFor: 'c1' })
  await oge(some(then))
  const later = await cardOne()
  expect(await send(later, 'c2')).toMatchObject({ intakeStatus: 'pending', waitingFor: 'c1' })
  expect(
    await call('hqIntake:prepareStart', 'repo::/repo', promptOf(later), chosenOf(later))
  ).toEqual({ status: 'pending', waitingFor: 'c1' })
  expect(new Set(capture.sessions)).toEqual(new Set(['c1']))
  expect(new Set(capture.operations.slice(-3)).size).toBe(1)

  // Taken there: only what that chat was given closes, and the rest may go on its own.
  capture.settlement = 'accepted'
  expect(await send(later, 'c2')).toEqual({ ok: false, reason: 'gone' })
  expect(new Set(capture.sessions)).toEqual(new Set(['c1']))
  expect(some(first).map(actionOf)).toEqual(first.map(() => 'sent'))
  expect(some(left).map(actionOf)).toEqual(left.map(() => null))
})

it('a GitLab line whose fold is still being sent does not go to a second chat', async () => {
  const ids = [comment(1, 'gitlab'), comment(2, 'gitlab')]
  await oge(ids)
  capture.worktree = 'repo::/repo'
  const card = await shown()
  const single = db.getInboxItem(ids[1])!
  let second: Promise<unknown> | undefined
  capture.checkpoint = (phase) => {
    if (phase === 'launch') {
      second = send(single, 'c2')
    }
  }
  try {
    await call('hqIntake:prepareStart', 'repo::/repo', promptOf(card), chosenOf(card))
  } finally {
    capture.checkpoint = () => {}
  }
  expect(await second).toMatchObject({ ok: false, intakeStatus: 'pending' })
  expect(capture.sessions).toEqual(['new'])
})

it("OGE's chat that closed after the card was shown gets nothing, the owner's own pick does", async () => {
  await oge([add(1)])
  const card = await shown()
  closeChat()
  expect(await send(card)).toEqual({ ok: false, reason: 'gone' })
  expect(capture.sessions).toEqual([])
  expect(open()).toEqual([card.id])
  expect(await send(card, 'c1', { note: '' })).toMatchObject({ ok: true })
  expect(capture.sessions).toEqual(['c1'])
})

it('a closed chat the old router named itself still takes the card', async () => {
  await oge([add(1, { route: { ...oldRoute, target: 'c1' } })])
  closeChat()
  expect(await send(await shown())).toMatchObject({ ok: true })
  expect(capture.sessions).toEqual(['c1'])
})

const slackRows = () => [
  add(1, { text: 'please rotate the staging key today' }),
  add(2, { text: 'and send Acme the new invoice please' })
]
const slackKept = 'please rotate the staging key today'

it.each([
  ['Slack', slackRows, () => slackKept],
  ['ClickUp', () => [comment(1, 'clickup'), comment(2, 'clickup')], () => linkOf(1, 'clickup')],
  ['GitLab', () => [comment(1, 'gitlab'), comment(2, 'gitlab')], () => linkOf(1, 'gitlab')]
])(
  'a line cut from the queued draft stays open, the one it carried closes: %s',
  async (_, rows, kept) => {
    const ids = rows()
    await oge(ids)
    const card = await shown()
    capture.sent = null
    capture.settlement = 'pending'
    expect(await send(card)).toMatchObject({ intakeStatus: 'pending' })
    capture.settlement = 'accepted'
    capture.drainedText = kept()
    const checks: Partial<HqIntakeSelection> = card.refId!.includes('gitlab') ? {} : { check: true }
    try {
      expect(await send(card, 'c1', checks)).toMatchObject({ ok: true })
      await close(card, 'sent', 'c1')
      expect(ids.map(actionOf)).toEqual(['sent', null])
      capture.drainedText = null
      capture.sent = 'accepted'
      const left = (await commands.pulseReadInbox(false)).find((item) => item.id === ids[1])!
      expect(await send(left, 'c2')).toMatchObject({ ok: true })
    } finally {
      capture.drainedText = null
    }
    expect(capture.sessions.at(-1)).toBe('c2')
  }
)

it.each(['gitlab', 'clickup'] as const)(
  'a draft whose words cannot be read closes nothing and is asked about again: %s',
  async (channel) => {
    const ids = [comment(1, channel), comment(2, channel)]
    await oge(ids)
    const card = await shown()
    capture.sent = null
    capture.settlement = 'pending'
    await send(card)
    capture.settlement = 'accepted'
    capture.unreadable = true
    const again = () => send(card, 'c1', channel === 'gitlab' ? {} : { check: true })
    try {
      expect(await again()).toMatchObject({ ok: false, intakeStatus: 'pending' })
      expect(ids.map(actionOf)).toEqual([null, null])
    } finally {
      capture.unreadable = false
    }
    expect(await again()).toMatchObject({ ok: true })
    expect(ids.map(actionOf)).toEqual(['sent', 'sent'])
    expect(new Set(capture.operations.slice(-2)).size).toBe(channel === 'gitlab' ? 1 : 2)
  }
)

it('a line cut from a draft stays open also when it is pressed alone after the switch to Old', async () => {
  const ids = slackRows()
  await oge(ids)
  capture.sent = null
  capture.settlement = 'pending'
  await send(await shown())
  capture.settlement = 'accepted'
  capture.drainedText = slackKept
  engine = 'orca'
  await watch.check()
  const row = (n: number) => db.getInboxItem(ids[n])!
  try {
    expect(await send(row(1), 'c1', { check: true })).toMatchObject({ intakeStatus: 'rejected' })
    expect(await send(row(0), 'c1', { check: true })).toMatchObject({ ok: true })
  } finally {
    capture.drainedText = null
  }
  expect(ids.map(actionOf)).toEqual(['sent', null])
})

it.each([
  ['the chat got it: not sent again', `look at ${linkOf(2, 'gitlab')}`, false, [null, 'sent']],
  ['the owner cut it: goes on its own', 'only my words', true, [null, null]]
])('a GitLab line of an edited draft pressed alone, %s', async (_, drained, goes, actions) => {
  const ids = [comment(1, 'gitlab'), comment(2, 'gitlab')]
  await oge(ids)
  capture.sent = null
  capture.settlement = 'pending'
  expect(await send(await shown())).toMatchObject({ intakeStatus: 'pending' })
  capture.settlement = 'accepted'
  capture.drainedText = drained
  try {
    expect(await send(db.getInboxItem(ids[1])!, 'c2')).toMatchObject({ ok: goes })
  } finally {
    capture.drainedText = null
  }
  expect(capture.sessions.includes('c2')).toBe(goes)
  expect(ids.map(actionOf)).toEqual(actions)
})

it('one request handled alone after the switch to Old leaves the other in Notes', async () => {
  for (const first of [0, 1]) {
    engine = 'oge'
    const ids = [add(1 + first * 10), add(2 + first * 10)]
    await oge(ids)
    await later(await shown())
    engine = 'orca'
    await watch.check()
    const notes = () => db.listWaitings({ status: 'open' })
    expect(notes()).toHaveLength(1)
    await close(db.getInboxItem(ids[first])!, 'skipped')
    expect(notes()).toHaveLength(1)
    await close(db.getInboxItem(ids[1 - first])!, 'skipped')
    expect(notes()).toEqual([])
  }
})

const shipped = async () => {
  folds.on = (await vi.importActual<typeof OgeFolds>('./oge-folds')).OGE_FOLDS
}
const cardsShown = () => commands.pulseReadInbox(false)
const cardWith = async (id: string) =>
  (await cardsShown()).find(
    (item) => item.id === id || item.engine?.members.some((member) => member.id === id)
  )!
const openNotes = () => db.listWaitings({ status: 'open' })

it.each([
  ['Slack', slackRows, () => slackKept],
  ['ClickUp', () => [comment(1, 'clickup'), comment(2, 'clickup')], () => linkOf(1, 'clickup')]
])('shipped: an edited draft of one request never closes another: %s', async (_, rows, kept) => {
  await shipped()
  const ids = rows()
  await oge(ids)
  capture.sent = null
  capture.settlement = 'pending'
  expect(await send(await cardWith(ids[0]))).toMatchObject({ intakeStatus: 'pending' })
  capture.settlement = 'accepted'
  capture.drainedText = kept()
  try {
    await oge([ids[0]])
    for (const id of ids) {
      await send(db.getInboxItem(id)!, 'c1', { check: true })
    }
  } finally {
    capture.drainedText = null
  }
  expect(ids.map(actionOf)[1]).toBeNull()
  expect((await cardsShown()).map((item) => item.id)).toContain(ids[1])
  expect(db.intake.turns.lookup(readHqIntake(db.getInboxItem(ids[1])!.refId)!)).toBeNull()
})

it('shipped: Later keeps a note per request, and one edited since keeps its own', async () => {
  await shipped()
  const ids = [add(1), add(2)]
  await oge(ids)
  for (const card of await cardsShown()) {
    expect(await later(card)).toEqual({ ok: true })
  }
  const row = db.getInboxItem(ids[1])!
  const edited = hqIntakeBellItem({ ...readHqIntake(row.refId)!, text: 'said another way' })
  db.setInboxCard(ids[1], { title: edited.title, body: null, refId: edited.refId ?? null })
  engine = 'orca'
  await watch.check()
  await close(db.getInboxItem(ids[0])!, 'skipped')
  expect(openNotes().map((note) => note.sourceRef)).toEqual(['slack:D1:1800000002.000100'])
  await close(db.getInboxItem(ids[1])!, 'skipped')
  expect(openNotes()).toEqual([])
})

it.each(['skipped', 'done'])(
  'shipped: a request of one file has a card of its own, and %s on another leaves it',
  async (action) => {
    await shipped()
    const ids = [add(1), add(2, { text: '', files: ['label.pdf'], summary: 'label.pdf' })]
    await oge(ids)
    const file = await cardWith(ids[1])
    expect(file.engine?.members.map(({ id }) => id)).toEqual([ids[1]])
    expect(file.body).toContain('label.pdf')
    const other = await cardWith(ids[0])
    await (action === 'done'
      ? phone('pulse.markInboxDone', { id: other.id, action, confirmedRef: other.refId })
      : close(other, action))
    expect(ids.map(actionOf)).toEqual([action, null])
    expect((await cardsShown()).map((item) => item.id)).toEqual([ids[1]])
  }
)

it.each(['orca', 'oge'] as const)(
  'shipped: one card acts the same with the old router and with OGE: %s',
  async (now) => {
    await shipped()
    const ids = [1, 2, 3, 4, 5].map((n) => add(n))
    const [sent, skipped, done, kept, burst] = ids
    const said = [
      readHqIntake(db.getInboxItem(burst)!.refId)!,
      { ...readHqIntake(db.getInboxItem(add(6))!.refId)!, text: 'and one more thing for you' }
    ]
    db.markInboxDone(db.listInbox()[0].id, 'done')
    const joined = hqIntakeBellItem(hqJoinDm(said))
    db.setInboxCard(burst, { title: joined.title, body: null, refId: joined.refId ?? null })
    await oge(ids)
    engine = now
    await watch.check()
    const cards = await cardsShown()
    expect(cards).toHaveLength(5)
    expect(cards.map((card) => card.engine?.members.length)).toEqual(
      cards.map(() => (now === 'oge' ? 1 : undefined))
    )
    const pressed = (id: string) => cards.find((card) => card.id === id)!

    expect(await send(pressed(sent))).toMatchObject({ ok: true })
    await close(pressed(sent), 'sent', 'c1')
    expect(capture.committed).toHaveLength(1)
    expect(capture.committed[0]).toContain('message 1')
    expect(capture.committed[0]).not.toContain('message 2')
    await later(pressed(skipped))
    await later(pressed(kept))
    await close(pressed(skipped), 'skipped')
    const over = { id: done, action: 'done', confirmedRef: pressed(done).refId }
    await phone('pulse.markInboxDone', over)
    expect(ids.map(actionOf)).toEqual(['sent', 'skipped', 'done', null, null])
    expect(openNotes().map((note) => note.sourceRef)).toEqual(['slack:D1:1800000004.000100'])

    // One row of two messages whose draft was edited: with Old it closes whole.
    capture.sent = null
    capture.settlement = 'pending'
    expect(await send(pressed(burst))).toMatchObject({ intakeStatus: 'pending' })
    capture.settlement = 'accepted'
    capture.drainedText = 'my own words'
    try {
      expect(await send(pressed(burst), 'c1', { check: true })).toMatchObject({ ok: true })
    } finally {
      capture.drainedText = null
    }
    expect(actionOf(burst)).toBe('sent')
    expect(open()).toEqual([kept])
  }
)

it('shipped: a note closes with its own card, also when another card has the same link', async () => {
  await shipped()
  engine = 'orca'
  await watch.check()
  const permalink = 'https://acme.slack.com/archives/D1/p1'
  const ids = [add(1, { permalink, text: 'same words' }), add(2, { permalink, text: 'same words' })]
  await later(db.getInboxItem(ids[0])!)
  await close(db.getInboxItem(ids[0])!, 'skipped')
  expect(openNotes()).toEqual([])
  expect(open()).toEqual([ids[1]])
})
