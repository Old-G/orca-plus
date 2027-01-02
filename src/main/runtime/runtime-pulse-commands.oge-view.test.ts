import { createHash } from 'node:crypto'
import { chmod, link, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hqIntakeBellItem, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import type { HqRouterMode } from '../../shared/hq-router-mode'
import { hqWaitingReplyBellItems } from '../../shared/hq-waiting-reply-bell'
import type { PulseInboxItem } from '../../shared/pulse-types'
import { passHqWaitingReply } from '../hq-today/hq-waiting-reply-pass'
import { engineEntry, shownCard } from '../hq-today/oge-actions'
import { ogeAnswerNow, watchOgeView, type OgeViewWatch } from '../hq-today/oge-view-source'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { OrcaRuntimeService } from './orca-runtime'
import { RpcDispatcher } from './rpc/dispatcher'
import { PULSE_METHODS } from './rpc/methods/pulse'
import { RuntimePulseCommands } from './runtime-pulse-commands'
import { noClientBrowserPages } from './rpc/testing/no-client-browser-pages.test-fixtures'

let dir: string
let file: string
let db: PulseDb
let commands: RuntimePulseCommands
let watch: OgeViewWatch
let engine: 'orca' | 'oge'
const changed = vi.fn()
let ids: string[]

function add(n: number, details: Partial<HqIntake> = {}): string {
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
    permalink: null,
    at: n,
    via: 'mention',
    directRequest: true,
    repoId: null,
    project: null,
    summary: `message ${n}`,
    ...details
  })
  return db.addInboxItem(input).record.id
}
const answer = (over: object = {}) =>
  writeFile(
    file,
    JSON.stringify({
      v: 1,
      at: Date.now(),
      goodAt: Date.now(),
      hints: { [ids[0]]: { trust: 'exact', chat: 'c1', name: 'store/labels' } },
      talks: [{ id: 'talk:1', cards: ids }],
      ...over
    })
  )

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oge-view-'))
  file = join(dir, 'hints.json')
  db = new PulseDb(':memory:')
  commands = new RuntimePulseCommands(() => db)
  ids = [add(1), add(2)]
  engine = 'oge'
  watch = watchOgeView(
    () => ({ hqRouterEngine: engine }),
    changed,
    file,
    (chat) => db.chats.isOpen(chat)
  )
  await watch.check()
  // The first read says the file is not there yet.
  changed.mockClear()
})
afterEach(async () => {
  watch.stop()
  db.close()
  await rm(dir, { recursive: true, force: true })
})

it('the phone and the Mac read the same view', async () => {
  const host = {
    parts: {
      events: { subscriptions: { getRegistrationVersion: () => 0 } },
      host: { getRuntimeId: () => 'runtime-test' },
      browser: noClientBrowserPages
    },
    pulseSnapshotOffMain: () => commands.pulseSnapshotOffMain(),
    pulseReadInbox: commands.pulseReadInbox.bind(commands),
    pulseGetSeenInboxItem: commands.pulseGetSeenInboxItem.bind(commands)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these methods read only the members above.
  const runtime = host as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: PULSE_METHODS })
  const call = async (method: string, params?: unknown): Promise<unknown> => {
    const response = await dispatcher.dispatch({ id: '1', authToken: '', method, params })
    return response.ok ? response.result : response.error
  }
  const raw = db.listInbox()
  await answer()
  await watch.check()

  const mac = await commands.pulseReadInbox(false)
  expect(mac.map((row) => row.engine?.members.length)).toEqual([1, 1])
  expect(await call('pulse.listInbox', {})).toEqual(mac)
  expect(await call('pulse.listInbox', { includeDone: true })).toEqual(mac)
  expect(await call('pulse.listInbox', { id: ids[1] })).toEqual(
    mac.filter((row) => row.id === ids[1])
  )
  expect(((await call('pulse.snapshot')) as { inbox: PulseInboxItem[] }).inbox).toEqual(mac)
  expect(commands.pulseListSeenInbox()).toEqual(mac)

  expect(db.listInbox()).toEqual(raw)
  engine = 'orca'
  expect(await commands.pulseReadInbox(false)).toEqual(raw)
  expect(commands.pulseListSeenInbox()).toEqual(raw)
})

it('a stale OGE answer shows the old way and says why', async () => {
  const raw = db.listInbox()
  const old = Date.now() - 121_000
  const cases = [
    [{ at: old }, 'stale'],
    [{ goodAt: old }, 'not-reading'],
    [{ talks: undefined }, 'old-format'],
    [{ v: 2 }, 'broken']
  ] as const
  expect(ogeAnswerNow()).toEqual({ ok: false, why: 'no-file' })
  for (const [over, why] of cases) {
    await answer(over)
    await watch.check()
    expect(ogeAnswerNow()).toEqual({ ok: false, why })
    expect(await commands.pulseReadInbox(false)).toEqual(raw)
  }
  // An answer goes stale by itself when OGE stops, without another read of the file.
  await answer()
  await watch.check()
  expect(ogeAnswerNow()?.ok).toBe(true)
  expect(ogeAnswerNow(Date.now() + 121_000)).toEqual({ ok: false, why: 'stale' })
})

it('says the cards changed when the answer or the switch does, and only then', async () => {
  await answer()
  await watch.check()
  expect(changed).toHaveBeenCalledTimes(1)
  await answer({ at: Date.now() + 5 })
  await watch.check()
  expect(changed).toHaveBeenCalledTimes(1)
  await answer({ talks: [{ id: 'talk:1', cards: ids, needs: 'talk' }] })
  await watch.check()
  expect(changed).toHaveBeenCalledTimes(2)
  engine = 'orca'
  await watch.check()
  expect(changed).toHaveBeenCalledTimes(3)
})

it('a closed chat with no known work is not the address', async () => {
  const chat = (state: 'working' | 'closed', at: number): unknown =>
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
        state,
        at
      }
    ])
  const target = async (): Promise<string | undefined> =>
    readHqIntake((await commands.pulseReadInbox(false)).find((row) => row.id === ids[0])!.refId)
      ?.route?.target
  chat('working', 1)
  await answer()
  await watch.check()
  expect(await target()).toBe('c1')
  changed.mockClear()

  // OGE's file says the same as before: only Orca+ knows.
  chat('closed', 2)
  expect(await target()).toBeUndefined()
  await watch.check()
  await watch.check()
  expect(changed).toHaveBeenCalledTimes(1)
  chat('working', 3)
  expect(await target()).toBe('c1')
})

const originalRoute: NonNullable<HqIntake['route']> = {
  target: 'new',
  targetTitle: null,
  repoId: 'repo-example',
  worktreeId: null,
  project: 'Example',
  level: 'worker',
  how: 'model',
  why: 'Open a new chat for this request',
  auto: false,
  alternatives: [{ sessionId: 'another-chat', title: 'Other', repoId: null, worktreeId: null }],
  confidence: null,
  model: null
}

async function bridge() {
  watch.stop()
  const hqPath = '/example/HQ/../HQ'
  let profile = 'profile-example'
  let mode: HqRouterMode | undefined = 'manual'
  const policyFile = join(dir, 'og-routing-v1.json')
  const now = Date.now()
  const scope = createHash('sha256')
    .update(JSON.stringify([profile, hqPath]))
    .digest('hex')
  const policy = {
    v: 1,
    rule: 'keep-new-dm-v1',
    mode,
    scope,
    since: now - 1_000,
    until: now + 60_000
  }
  const message = (n: number, details: Partial<HqIntake> = {}) =>
    add(n, {
      channel: 'DABC123',
      route: originalRoute,
      ...details
    })
  const id = message(3)
  const hint = { trust: 'hint', chat: 'candidate', name: 'Example candidate' }
  db.noteSessions([
    {
      sessionId: hint.chat,
      address: null,
      agent: 'claude',
      worktreeId: null,
      workspace: 'example',
      project: null,
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      state: 'working',
      at: now
    }
  ])
  await answer({ hints: { [id]: hint }, talks: [] })
  await writeFile(policyFile, JSON.stringify(policy), { mode: 0o600 })
  watch = watchOgeView(
    () => ({ hqRouterEngine: engine, hqRouterMode: mode, hqPath }),
    changed,
    file,
    (chat) => db.chats.isOpen(chat),
    { profileId: () => profile, file: policyFile }
  )
  await watch.check()
  const log = (refId: string | null, item = db.getInboxItem(id)!) =>
    engineEntry({ item, shown: shownCard(item.id, refId), action: 'start', chosen: 'chosen-chat' })
  return {
    id,
    hint,
    message,
    policy,
    policyFile,
    log,
    read: () => commands.pulseGetSeenInboxItem(id)!,
    setProfile: (next: string) => {
      profile = next
    },
    setMode: (next: HqRouterMode | undefined) => {
      mode = next
    }
  }
}

it.runIf(!!process.getuid)(
  'keeps the whole new route and logs only the version actually shown in manual',
  async () => {
    const { id, read, log, setMode, setProfile } = await bridge()
    const stored = db.getInboxItem(id)!
    const counted = commands.pulseListSeenInbox().find((row) => row.id === id)!
    expect(readHqIntake(counted.refId)?.route).toEqual(originalRoute)
    expect((await log(counted.refId))?.fallbackWhy).not.toBe('og:keep-new-dm-v1')
    expect((await log(stored.refId))?.fallbackWhy).not.toBe('og:keep-new-dm-v1')
    const seen = read()
    expect(seen).toMatchObject({
      title: stored.title,
      body: stored.body,
      actions: stored.actions,
      engine: { chat: 'candidate', trust: 'hint' }
    })
    expect(await log(seen.refId)).toMatchObject({
      engine: 'orca',
      orcaTarget: 'new',
      ogeTarget: 'candidate',
      ogeTrust: 'hint',
      foldSize: 1,
      action: 'start',
      chosen: 'chosen-chat',
      fallbackWhy: 'og:keep-new-dm-v1'
    })
    expect(
      (await log(seen.refId, { ...stored, createdAt: stored.createdAt + 1 }))?.fallbackWhy
    ).not.toBe('og:keep-new-dm-v1')
    expect((await log(seen.refId, { ...stored, refId: `${stored.refId} ` }))?.fallbackWhy).not.toBe(
      'og:keep-new-dm-v1'
    )

    setMode('auto')
    expect(readHqIntake(read().refId)?.route?.target).toBe('candidate')
    expect((await log(seen.refId))?.fallbackWhy).not.toBe('og:keep-new-dm-v1')
    setMode('manual')
    await watch.check()
    expect((await log(seen.refId))?.fallbackWhy).not.toBe('og:keep-new-dm-v1')
    const again = read()
    expect((await log(again.refId))?.fallbackWhy).toBe('og:keep-new-dm-v1')
    setProfile('other-profile')
    expect(readHqIntake(read().refId)?.route?.target).toBe('candidate')
    expect((await log(again.refId))?.fallbackWhy).not.toBe('og:keep-new-dm-v1')
  }
)

it.runIf(!!process.getuid)(
  'keeps its hands off other routes, conversations, hints and modes',
  async () => {
    const { id, hint, message, policy, policyFile, read, setMode, log } = await bridge()
    const oldId = ids[0]
    const thread = message(4, { threadTs: '1800000000.000100' })
    const burst = message(5, { more: ['1800000004.000100'] })
    const group = message(6, { venue: 'group' })
    const short = message(7, { channel: 'D12345' })
    const named = message(8, { route: { ...originalRoute, target: 'named-chat' } })
    const ledger = message(9, { conversationId: 'conversation-example' })
    const answered = message(10, { aiVia: 'answer' })
    const sent = message(11, { sent: { chat: 'sent-chat', title: null, at: policy.since } })
    const root = message(12, { threadTs: '1800000012.000100' })
    const exact = message(13)
    const unknown = message(14)
    const refused = message(15, { notMine: [{ chat: hint.chat, title: null, reason: '' }] })
    const cases = [
      thread,
      burst,
      group,
      short,
      named,
      ledger,
      answered,
      sent,
      root,
      exact,
      unknown,
      refused,
      oldId,
      id
    ]
    await answer({
      hints: {
        ...Object.fromEntries(cases.map((key) => [key, hint])),
        [exact]: { ...hint, trust: 'exact' },
        [unknown]: { ...hint, chat: 'unknown-chat' }
      },
      talks: []
    })
    await watch.check()
    const targets = () =>
      cases.map((key) => readHqIntake(commands.pulseGetSeenInboxItem(key)!.refId)?.route?.target)
    expect(targets()).toEqual([
      'candidate',
      'candidate',
      'candidate',
      'candidate',
      'candidate',
      'new',
      'candidate',
      'new',
      'new',
      'candidate',
      'unknown-chat',
      'new',
      'candidate',
      'new'
    ])
    for (const mode of ['auto', 'pause', undefined] as const) {
      setMode(mode)
      expect(readHqIntake(read().refId)?.route?.target).toBe('candidate')
    }
    setMode('manual')
    engine = 'orca'
    expect(read()).toEqual(db.getInboxItem(id))
    engine = 'oge'

    const createdAt = db.getInboxItem(id)!.createdAt
    const inFuture = vi.spyOn(Date, 'now').mockReturnValue(createdAt + 1)
    try {
      await writeFile(policyFile, JSON.stringify({ ...policy, since: createdAt + 1 }))
      await watch.check()
      expect(readHqIntake(read().refId)?.route?.target).toBe('candidate')
      await writeFile(policyFile, JSON.stringify(policy))
      await watch.check()
      const seen = read()
      expect((await log(seen.refId))?.fallbackWhy).toBe('og:keep-new-dm-v1')
      inFuture.mockReturnValue(policy.until)
      expect(readHqIntake(read().refId)?.route?.target).toBe('candidate')
      expect((await log(seen.refId))?.fallbackWhy).not.toBe('og:keep-new-dm-v1')
    } finally {
      inFuture.mockRestore()
    }
  }
)

it.runIf(!!process.getuid)('falls back to OGE on policy file refusals', async () => {
  const { policy, policyFile, read } = await bridge()
  const text = JSON.stringify(policy)
  const target = () => readHqIntake(read().refId)?.route?.target
  expect(target()).toBe('new')
  for (const invalid of [
    '{broken',
    JSON.stringify({ ...policy, extra: true }),
    text.replace('{', '{"v":2,'),
    text.replace(',', ',\n'),
    `${text}${' '.repeat(2048)}`,
    JSON.stringify({ ...policy, scope: 'a'.repeat(64) }),
    JSON.stringify({ ...policy, since: policy.until - 1 }),
    JSON.stringify({ ...policy, until: policy.since + 1 }),
    JSON.stringify({ ...policy, until: policy.since + 604_800_001 })
  ]) {
    await writeFile(policyFile, invalid)
    await watch.check()
    expect(target(), invalid.slice(0, 200)).toBe('candidate')
  }
  await writeFile(policyFile, ` ${text}\n`)
  await chmod(policyFile, 0o644)
  await watch.check()
  expect(target()).toBe('candidate')
  await chmod(policyFile, 0o600)
  await chmod(dir, 0o755)
  await watch.check()
  expect(target()).toBe('candidate')
  await chmod(dir, 0o700)
  const copy = join(dir, 'copy.json')
  await link(policyFile, copy)
  await watch.check()
  expect(target()).toBe('candidate')
  await rm(policyFile)
  await symlink(copy, policyFile)
  await watch.check()
  expect(target()).toBe('candidate')
  await rm(policyFile)
  await watch.check()
  expect(target()).toBe('candidate')
  await writeFile(policyFile, ` ${text}\n`, { mode: 0o600 })
  await watch.check()
  expect(target()).toBe('new')
})

it.each(['orca', 'oge'] as const)(
  'Pass to chat on an answer goes once to the chat that asked, with %s',
  async (now) => {
    db.noteSessions(
      ['asker', 'c1'].map((sessionId) => ({
        sessionId,
        address: null,
        agent: 'claude',
        worktreeId: null,
        workspace: 'work',
        project: null,
        contextPct: null,
        parentSessionId: null,
        taskRef: null,
        state: 'working' as const,
        at: 1
      }))
    )
    const { id } = db.addWaiting({
      direction: 'on-them',
      title: 'Which hours?',
      source: 'agent',
      agentSessionId: 'asker'
    })
    db.recordWaitingReply(id, { ts: '4.1', text: 'Sun to Thu', author: 'Ann' })
    const open = () => db.listWaitings({ status: 'open' })
    const [{ replaces: _replaces, ...bell }] = hqWaitingReplyBellItems(open(), () => null)
    const card = db.addInboxItem(bell).record
    // OGE names another chat for the answer and puts it in one talk with the requests.
    await answer({
      hints: { [card.id]: { trust: 'exact', chat: 'c1', name: 'store/labels' } },
      talks: [{ id: 'talk:1', cards: [...ids, card.id] }]
    })
    engine = now
    await watch.check()

    const shown = await commands.pulseReadInbox(false)
    expect(shown).toHaveLength(3)
    expect(shown.find((row) => row.id === card.id)).toEqual(card)

    const sent: [string | null, string][] = []
    const pass = () =>
      passHqWaitingReply(
        {
          listOpen: open,
          answerTarget: (question, ts) => db.router.answerTarget(question, ts, true),
          deliver: async (waiting, prompt) => {
            sent.push([waiting.agentSessionId, prompt])
            return true
          },
          markDelivered: (question, ts) => void db.markWaitingReplyDelivered(question, ts)
        },
        id,
        '4.1'
      )
    expect(await pass()).toEqual({ ok: true, deliveredTo: 'asker' })
    expect(await pass()).toEqual({ ok: false, reason: 'gone' })
    expect(sent).toEqual([['asker', expect.stringContaining('Sun to Thu')]])
    expect(
      (await commands.pulseReadInbox(false)).flatMap((row) => row.engine?.members ?? [])
    ).toHaveLength(now === 'oge' ? 2 : 0)
  }
)
