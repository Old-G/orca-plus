import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hqIntakeBellItem, readHqIntake } from '../../shared/hq-slack-intake'
import { hqWaitingReplyBellItems } from '../../shared/hq-waiting-reply-bell'
import type { PulseInboxItem } from '../../shared/pulse-types'
import { passHqWaitingReply } from '../hq-today/hq-waiting-reply-pass'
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

function add(n: number): string {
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
    summary: `message ${n}`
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
