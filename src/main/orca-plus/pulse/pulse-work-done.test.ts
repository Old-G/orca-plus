// Custom build (P6): the owner's Done must never take off what he did not see, lose the stage it covers,
// or bring back a year of old rows; and no chat may press it.
import { afterEach, expect, it } from 'vitest'
import type { HqWorkPlanFile } from './pulse-works'
import { HQ_PROGRESS_KEEPS_SINCE, hqWorkPlanRowShown } from '../../../shared/hq-work-done'
import { HQ_CARD_TO_PROJECT_METHODS } from '../../runtime/rpc/methods/hq-card-to-project'
import { HQ_JOB_METHODS } from '../../runtime/rpc/methods/hq-jobs'
import { HQ_LEDGER_METHODS } from '../../runtime/rpc/methods/hq-ledger'
import { HQ_PLUS_PHONE_METHODS } from '../../runtime/rpc/methods/hq-plus-phone'
import { HQ_PROJECTS_METHODS } from '../../runtime/rpc/methods/hq-projects'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../../runtime/rpc/callers/rpc-caller-identity'
import { rpcContextFromTransport } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'
import {
  pairedDeviceTypistOf,
  pairedThroughComputer
} from '../../runtime/rpc/server/pairing/paired-device-typist'
import { PulseDb } from './pulse-db'
import { setTaskLock, taskLocks } from './pulse-task-locks'
import { PulseCore } from './pulse-core'
import { acceptWork, returnWork } from './pulse-work-done'
import { pulseWorkStages } from './pulse-work-stages'
import { syncWorks } from './pulse-works'

const SINCE = HQ_PROGRESS_KEEPS_SINCE
const cores: PulseCore[] = []
afterEach(() => cores.splice(0).forEach((core) => core.close()))

function setup() {
  let now = SINCE + 1000
  const core = new PulseCore(':memory:', { now: () => (now += 1) })
  cores.push(core)
  const stages = pulseWorkStages(() => core)
  const write = (task: string, stage: 'doing' | 'works', evidence: string | null = null) =>
    stages.append({
      work: 'refunds',
      task,
      stage,
      by: 'agent',
      sessionId: 'worker',
      at: now,
      evidence,
      partial: null,
      report: null,
      ask: null,
      note: null
    }).record.id
  const stageOf = (task: string) => stages.states().find((state) => state.task === task)?.current
  return { core, stages, write, stageOf }
}
const press = (task: string, seen: number | null, shown: string | null = null) => ({
  work: 'refunds',
  task,
  seen,
  shown
})

it('accepts only what the owner saw: a record made meanwhile keeps its task', () => {
  const { core, write, stageOf } = setup()
  const seen = write('T1', 'doing')
  write('T2', 'doing')
  const newer = write('T2', 'works', 'https://acme.example/live')
  const result = acceptWork(core, [press('T1', seen), press('T2', newer - 1), press('T3', null)])
  expect(result).toEqual({ accepted: 2, changed: 1 })
  expect([stageOf('T1'), stageOf('T2'), stageOf('T3')].map((state) => state?.stage)).toEqual([
    'accepted',
    'works',
    'accepted'
  ])
  expect(stageOf('T1')?.at).toBe(stageOf('T3')?.at)
  // The same press again, from a second window: nothing is written twice.
  expect(acceptWork(core, [press('T1', seen), press('T3', null)])).toEqual({
    accepted: 0,
    changed: 2
  })
})

it('a return brings back the very stage there was, and Done works again after it', () => {
  const { core, write, stageOf } = setup()
  const doing = write('T1', 'doing')
  acceptWork(core, [press('T1', doing), press('T2', null)])
  const ids = [stageOf('T1')!.id, stageOf('T2')!.id]
  expect(() => write('T1', 'works', 'https://acme.example/live')).toThrow('already accepted')
  expect(returnWork(core, [...ids, doing])).toEqual({ returned: 2 })
  expect(returnWork(core, ids)).toEqual({ returned: 0 })
  expect(stageOf('T1')?.id).toBe(doing)
  expect(stageOf('T2')).toBeUndefined()
  expect(acceptWork(core, [press('T1', doing)]).accepted).toBe(1)
  expect(stageOf('T1')?.stage).toBe('accepted')
  expect(() => core.db.exec('DELETE FROM work_stage_returns')).toThrow('append-only')
  expect(() => core.db.exec('UPDATE work_stage_returns SET at = 0')).toThrow('append-only')
})

it('no chat, CLI or plugin presses Done or takes it back', async () => {
  const db = new PulseDb(':memory:')
  try {
    const runtime = { pulseWorkStages: () => db.workStages }
    const call = async (name: string, params: unknown, context: object): Promise<unknown> => {
      const method = HQ_LEDGER_METHODS.find((one) => one.name === name)!
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these.
      return method.handler(params as never, { runtime, ...context } as never)
    }
    const done = { tasks: [press('T1', null)] }
    const agents = [
      { caller: LOCAL_CLI_RPC_CALLER },
      { caller: { kind: 'paired-device', deviceId: 'phone', agent: true } },
      { caller: DESKTOP_RPC_CALLER, plugin: {} },
      {}
    ]
    for (const context of agents) {
      await expect(call('hq.workDone', done, context)).rejects.toThrow('Only the owner')
      await expect(call('hq.workReturn', { acceptedIds: [1] }, context)).rejects.toThrow('Only the')
    }
    expect(db.workStages.states()).toEqual([])
    const owner = { caller: DESKTOP_RPC_CALLER }
    await expect(call('hq.workDone', done, owner)).resolves.toMatchObject({ accepted: 1 })
  } finally {
    db.close()
  }
})

const row = (deviceId: string, more: Partial<DeviceEntry>): DeviceEntry => ({
  deviceId,
  name: deviceId,
  scope: 'mobile',
  pairedAt: 1,
  lastSeenAt: 1,
  ...more
})
const behind = { originClientInstanceId: 'app' }
const DEVICES = [
  row('mac', { scope: 'runtime' }),
  row('relayed', { parentDeviceId: 'mac', ...behind }),
  row('ticket', { createdByDeviceId: 'mac', ...behind }),
  // What a phone signs in as once it has its own key: only `forkedFrom` leads to the computer.
  row('scanned', { forkedFrom: 'ticket', credentialKind: 'device-key' }),
  row('qr-ticket', {}),
  row('qr', { forkedFrom: 'qr-ticket', credentialKind: 'device-key' })
]
const deviceOf = (id: string) => DEVICES.find((one) => one.deviceId === id) ?? null

/** `claim`: whom the computer behind the phone says it is now; null while it is offline. */
const phoneOf = (deviceId: string, claim: string | null, host: string | null = 'ann') => ({
  caller: { kind: 'paired-device', deviceId },
  clientKind: 'mobile',
  // Through the dispatcher's own copy of the transport's facts: a field it drops would open the gate.
  pairedThroughComputer: rpcContextFromTransport(
    {} as never,
    { id: '1', method: 'hq.workDone' } as never,
    {
      pairedThroughComputer: pairedThroughComputer(
        row(deviceId, deviceOf(deviceId) ?? {}),
        deviceOf
      )
    },
    undefined
  ).pairedThroughComputer,
  runtime: {
    parts: {
      bots: { getConnectorCloud: () => ({ signedInAccount: () => host }) },
      host: {
        pairedDeviceAccount: (id: string) =>
          pairedDeviceTypistOf(id, deviceOf, null, () =>
            claim ? { id: claim, name: claim } : null
          )
      }
    }
  }
})

it('a paired computer and a phone behind it give none of the owner’s words, whoever they say they are', () => {
  const words = [
    ...HQ_LEDGER_METHODS.filter((one) =>
      /workDone|workReturn|conversation|attribution/.test(one.name)
    ),
    ...HQ_JOB_METHODS.filter((one) => one.name === 'hq.jobReply'),
    ...HQ_CARD_TO_PROJECT_METHODS,
    ...HQ_PLUS_PHONE_METHODS,
    // These three write to ClickUp under his name; the rest of the requests' buttons only change HQ's own files.
    ...HQ_PROJECTS_METHODS.filter((one) =>
      /OnDesktop$|\.(sendClickUpReply|createSlackDraftTask|createVoiceTask)$/.test(one.name)
    )
  ]
  expect(words).toHaveLength(19)
  const refusal = async (
    method: (typeof words)[number],
    claim: string | null,
    agent?: true,
    phone?: object
  ) => {
    const context = {
      caller: { kind: 'paired-device', deviceId: 'mac', ...(agent ? { agent } : {}) },
      clientKind: 'runtime',
      deviceSelf: { orcaAccount: () => (claim ? { id: claim } : null) },
      runtime: {
        parts: {
          bots: { getConnectorCloud: () => ({ signedInAccount: () => 'ann' }) },
          host: { pairedDeviceAccount: (_id: string, account: unknown) => account }
        }
      },
      ...phone
    }
    const params = { tasks: [], acceptedIds: [], slugs: [] }
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only these.
      await method.handler(params as never, context as never)
    } catch (error) {
      return error instanceof Error && error.message.startsWith('Only the owner')
    }
    return false
  }
  return Promise.all(
    words.map(async (method) => {
      const answers = [
        await refusal(method, 'bob'),
        await refusal(method, 'ann', true),
        await refusal(method, 'ann'),
        await refusal(method, null),
        await refusal(method, null, undefined, phoneOf('relayed', null)),
        await refusal(method, null, undefined, phoneOf('scanned', null)),
        await refusal(method, null, undefined, phoneOf('scanned', 'bob')),
        await refusal(method, null, undefined, phoneOf('scanned', 'ann')),
        await refusal(method, null, undefined, phoneOf('qr', null)),
        await refusal(method, null, undefined, phoneOf('scanned', null, null)),
        await refusal(method, null, undefined, phoneOf('scanned', 'bob', null)),
        await refusal(method, null, undefined, phoneOf('qr', null, null)),
        await refusal(method, null, undefined, {
          caller: DESKTOP_RPC_CALLER,
          clientKind: undefined
        })
      ]
      const desktop = [true, true, true, true]
      // Only one paired by this host's own QR passes, signed in or not.
      const phones = [true, true, true, true, false, true, true, false]
      const window = false
      expect([method.name, ...answers]).toEqual([method.name, ...desktop, ...phones, window])
    })
  )
})

const file = (rows: string[], more: Partial<HqWorkPlanFile> = {}): HqWorkPlanFile => ({
  key: 'refunds',
  path: '/hq/runs/refunds.md',
  mtime: SINCE,
  fileId: 'file-1',
  text: `# Refunds\n\nLead chat: chat/lead-refunds\n\n| # | Task | Status |\n|---|---|---|\n${rows
    .map((row) => `| ${row} |\n`)
    .join('')}`,
  ...more
})

it('holds a row once open or taken since the boundary, through DONE and a rename; not older ones', () => {
  const { core, stages } = setup()
  const keptOf = (key: string) =>
    stages
      .works()
      .find((work) => work.key === key)
      ?.tasks.flatMap((task) => (task.kept ? task.id : []))
  setTaskLock(core, { plan: 'refunds', row: 'OLD', sessionId: 'a', at: SINCE - 1 })
  setTaskLock(core, { plan: 'refunds', row: 'NEW', sessionId: 'b', at: SINCE })
  const closed = ['OLD | x | DONE', 'NEW | x | DONE']
  syncWorks(core, [file([...closed, 'T1 | x | in progress'])])
  expect(keptOf('refunds')).toEqual(['NEW', 'T1'])
  const allDone = [...closed, 'T1 (DEV-1) | x | DONE']
  syncWorks(core, [file(allDone)])
  expect(keptOf('refunds')).toEqual(['NEW', 'T1 (DEV-1)'])
  syncWorks(core, [file(allDone, { key: 'returns', path: '/hq/runs/returns.md' })])
  expect(keptOf('returns')).toContain('T1 (DEV-1)')
})

it('a row its plan reopened or rewrote after the screen was read stays, the one shown goes', () => {
  const { core, stages, stageOf } = setup()
  const rows = ['T1 (DEV-1) | x | DONE', 'T2 | x | DONE', 'T3 | x | DONE', 'T4 a | x | DONE']
  syncWorks(core, [file(rows)])
  const shown = new Map(
    stages.works()[0].tasks.map((task) => [task.id.split(' ')[0], hqWorkPlanRowShown(task)])
  )
  syncWorks(core, [
    file(['T1 (DEV-1) | x | in progress', 'T2 | x | DONE, once more', rows[2], rows[3]])
  ])
  const presses = ['T1', 'T2', 'T3', 'T4'].map((task) => press(task, null, shown.get(task)))
  expect(acceptWork(core, presses)).toEqual({ accepted: 2, changed: 2 })
  expect(['T1', 'T2', 'T3', 'T4'].map((task) => stageOf(task)?.stage)).toEqual([
    undefined,
    undefined,
    'accepted',
    'accepted'
  ])
})

it('of rows with one first word none is lost, and a new plan under an old name takes none', () => {
  const { core, stages } = setup()
  const idsOf = (key: string) =>
    stages
      .works()
      .find((work) => work.key === key)
      ?.tasks.flatMap(({ id, kept }) => (kept ? id : []))
  syncWorks(core, [file(['T2 x | x | in progress', 'T2 y | x | in progress'])])
  syncWorks(core, [file(['T2 z | x | DONE'])])
  expect(idsOf('refunds')).toEqual(['T2 x', 'T2 y'])
  const renamed = file(['T2 z | x | DONE'], { key: 'returns', path: '/hq/runs/returns.md' })
  syncWorks(core, [renamed])
  syncWorks(core, [renamed, file(['N1 | x | DONE'], { fileId: 'file-2' })])
  expect(idsOf('returns')).toEqual(['T2 x', 'T2 y'])
  expect(idsOf('refunds')).toEqual([])
})

it('holds a row through a rename there and back, and while the plan and its archive have lost it', () => {
  const { core, stages } = setup()
  const tasksOf = (key: string) =>
    stages
      .works()
      .find((work) => work.key === key)
      ?.tasks.map(({ id, done, kept }) => [id, done, kept])
  const renamed = { key: 'returns', path: '/hq/runs/returns.md' }
  syncWorks(core, [file(['T1 | x | in progress'])])
  syncWorks(core, [file(['T1 | x | in progress', 'T2 | x | in progress'], renamed)])
  syncWorks(core, [file(['T1 (DEV-1) | x | DONE', 'T2 | x | DONE'], renamed)])
  syncWorks(core, [file(['T1 (DEV-1) | x | DONE', 'T2 | x | DONE'])])
  const both = [
    ['T1 (DEV-1)', true, true],
    ['T2', true, true]
  ]
  expect(tasksOf('refunds')).toEqual(both)
  syncWorks(core, [file(['T1 (DEV-1) | x | DONE'])])
  expect(tasksOf('refunds')).toEqual(both)
  syncWorks(core, [file(['T1 (DEV-1) | x | DONE', 'T2 | x | DONE'])])
  expect(tasksOf('refunds')).toEqual(both)
})

/** Two plans, their rows, stages and locks; `refunds` is then renamed and its name goes to another file. */
function reuse() {
  const t = setup()
  const born = SINCE + 5000
  const sheet = (key: string, fileId: string | null, row: string) =>
    file([row], { key, path: `/hq/runs/${key}.md`, fileId })
  const shown = () =>
    Object.fromEntries(
      t.stages
        .works()
        .map((work) => [work.key, work.tasks.filter((task) => task.kept).map((task) => task.task)])
    )
  const lockOf = () =>
    Object.fromEntries(
      taskLocks(t.core).map((lock) => [`${lock.plan}:${lock.row}`, lock.sessionId])
    )
  const idOf = (key: string) =>
    t.core.db.prepare('SELECT work_id FROM hq_work WHERE plan_key = ?').get(key)?.work_id
  syncWorks(t.core, [sheet('refunds', '1:1:1', 'T1 | old | in progress')])
  setTaskLock(t.core, { plan: 'refunds', row: 'T1', sessionId: 'old', at: born - 1 })
  t.write('T1', 'doing')
  return { ...t, born, sheet, shown, lockOf, idOf }
}

it.each(['renamed first', 'new first'])(
  'a renamed plan and a new one under its old name, read together: %s',
  (order) => {
    const { core, stages, born, sheet, shown, lockOf, idOf } = reuse()
    const work = idOf('refunds')
    // Taken after the new file appeared, before it was read: this one is the new plan's.
    setTaskLock(core, { plan: 'refunds', row: 'T2', sessionId: 'new', at: born + 1 })
    const batch = [
      sheet('archived', '1:1:1', 'T9 | other | DONE'),
      sheet('refunds', `1:2:${born}.5`, 'T1 | unrelated | DONE')
    ]
    syncWorks(core, order === 'new first' ? batch.toReversed() : batch)
    expect(shown()).toEqual({ archived: ['old'], refunds: [] })
    expect(lockOf()).toEqual({ 'archived:T1': 'old', 'refunds:T2': 'new' })
    expect(stages.states().map((state) => state.work)).toEqual(['archived'])
    expect(idOf('archived')).toBe(work)
    expect(idOf('refunds')).not.toBe(work)
  }
)

it('two plans that swap names swap their rows, stages and locks too', () => {
  const { core, stages, born, sheet, shown, lockOf } = reuse()
  const rows = { a: 'T1 | old | in progress', b: 'T1 | other | in progress' }
  syncWorks(core, [sheet('refunds', '1:1:1', rows.a), sheet('returns', '1:2:1', rows.b)])
  setTaskLock(core, { plan: 'returns', row: 'T1', sessionId: 'other', at: born })
  const gone = 'T9 | x | DONE'
  syncWorks(core, [sheet('returns', '1:1:1', gone), sheet('refunds', '1:2:1', gone)])
  expect(shown()).toEqual({ returns: ['old'], refunds: ['other'] })
  expect(lockOf()).toEqual({ 'returns:T1': 'old', 'refunds:T1': 'other' })
  expect(stages.states().map((state) => state.work)).toEqual(['returns'])
})

it('a file saved by replacing it, or one the disk cannot tell apart, stays the same plan', () => {
  const { core, born, sheet, shown, lockOf, idOf } = reuse()
  const work = idOf('refunds')
  for (const fileId of [`1:2:${born}`, null, '1:3:3']) {
    syncWorks(core, [sheet('refunds', fileId, 'T9 | x | DONE')])
    expect(idOf('refunds')).toBe(work)
  }
  const twin = [sheet('refunds', '1:3:3', 'T9 | x | DONE'), sheet('copy', '1:3:3', 'T9 | x | DONE')]
  syncWorks(core, twin.toReversed())
  expect(idOf('refunds')).toBe(work)
  expect(shown()).toEqual({ refunds: ['old'], copy: [] })
  expect(lockOf()).toEqual({ 'refunds:T1': 'old' })
})

it('a removed plan whose name another plan took still waits for Done', () => {
  const { core, stages, sheet, lockOf } = reuse()
  const other = 'T1 | other | in progress'
  syncWorks(core, [
    sheet('refunds', '1:1:1', 'T1 | old | in progress'),
    sheet('returns', '1:2:1', other)
  ])
  syncWorks(core, [sheet('refunds', '1:2:1', other)])
  // `returns` itself is marked gone by the pass over the disk, which is not part of this test.
  const waiting = stages
    .works()
    .filter((work) => work.key !== 'returns')
    .map((work) => [work.key, work.tasks.map((task) => task.task)])
  expect(waiting).toHaveLength(2)
  const [removed] = waiting.find(([key]) => key !== 'refunds')!
  expect(waiting).toContainEqual([removed, ['old']])
  expect(waiting).toContainEqual(['refunds', ['other']])
  const lost = stages.works().map((work) => [work.key, !!work.pathTaken])
  expect(lost).toContainEqual([removed, true])
  expect(lost).toContainEqual(['refunds', false])
  expect(stages.states().map((state) => state.work)).toEqual([removed])
  expect(lockOf()).toEqual({ [`${removed}:T1`]: 'old' })
  const seen = stages.states()[0].current.id
  expect(acceptWork(core, [{ ...press('T1', seen), work: String(removed) }]).accepted).toBe(1)
})

it('a plan that lost its Lead line and its name keeps its rows waiting', () => {
  const { core, stages, born, sheet } = reuse()
  const notes = { ...sheet('notes', '1:1:1', ''), text: '# Notes' }
  syncWorks(core, [notes, sheet('refunds', `1:2:${born}`, 'T1 | unrelated | DONE')])
  const of = (key: string) => stages.works().find((work) => work.key === key)
  expect(of('notes')?.tasks.map((task) => task.task)).toEqual(['old'])
  expect(of('refunds')?.tasks.some((task) => task.kept)).toBe(false)
})

it('Done pressed on a plan does not accept the same row of a plan that has its name now', () => {
  const { core, stages, sheet, idOf } = reuse()
  const row = 'T2 | same | in progress'
  syncWorks(core, [sheet('refunds', '1:1:1', row)])
  const [work] = stages.works()
  const shown = hqWorkPlanRowShown(work.tasks.find((task) => task.id === 'T2')!)
  const stale = { ...press('T2', null, shown), workId: work.workId }
  expect(work.workId).toBe(idOf('refunds'))
  syncWorks(core, [sheet('renamed', '1:1:1', row), sheet('refunds', '1:2:1', row)])
  expect(acceptWork(core, [stale])).toEqual({ accepted: 0, changed: 1 })
  expect(acceptWork(core, [{ ...stale, workId: idOf('refunds') as string }]).accepted).toBe(1)
})

it('a new file does not become the removed plan whose name another plan took and left', () => {
  const { core, sheet, idOf } = reuse()
  const removed = idOf('refunds')
  const other = 'T1 | other | in progress'
  syncWorks(core, [
    sheet('refunds', '1:1:1', 'T1 | old | in progress'),
    sheet('returns', '1:2:1', other)
  ])
  syncWorks(core, [sheet('refunds', '1:2:1', other)])
  syncWorks(core, [sheet('returns', '1:2:1', other)])
  syncWorks(core, [sheet('returns', '1:2:1', other), sheet('refunds', '1:9:1', other)])
  expect(idOf('refunds')).not.toBe(removed)
})

it('a plan that took the path of one of an HQ folder that was off comes back by that path', () => {
  const { core, idOf } = reuse()
  const at = (hq: string, key: string, fileId: string) =>
    file(['T1 | x | in progress'], { key, path: `/${hq}/runs/${key}.md`, fileId })
  const there = [at('other', 'refunds', '2:1:1')]
  const away = () => syncWorks(core, there, {}, new Set(['refunds']))
  syncWorks(core, [at('hq', 'refunds', '1:1:1'), at('hq', 'returns', '1:2:1')])
  const taker = idOf('returns')
  away()
  syncWorks(core, [at('hq', 'refunds', '1:2:1')], {}, new Set(['refunds']))
  expect(idOf('refunds')).toBe(taker)
  away()
  syncWorks(core, [at('hq', 'refunds', '1:7:1')], {}, new Set(['refunds']))
  expect(idOf('refunds')).toBe(taker)
})
