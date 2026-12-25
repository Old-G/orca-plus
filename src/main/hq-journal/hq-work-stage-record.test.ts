// Custom build (hq-work-stages, P2): a stage is recorded for the right task, append-only, and never says
// more than was proved: «works» without proof and «accepted» by a chat are refused.
import { mkdtemp, mkdir, rename, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { chatRoleOf, setChatRole } from '../orca-plus/pulse/pulse-chat-links'
import { liveSessionOf } from '../orca-plus/pulse/pulse-chat-chain'
import { setTaskLock, taskLockOf, taskRowsOf } from '../orca-plus/pulse/pulse-task-locks'
import { pulseWorkStages } from '../orca-plus/pulse/pulse-work-stages'
import { createHqWorkStageRecorder } from './hq-work-stage-record'

const PLAN = '2026-12-26-refunds'
const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const PROOF = 'https://github.com/acme/api/pull/9 is live'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0)) {
    await clean()
  }
})

async function setup() {
  const hq = await mkdtemp(join(tmpdir(), 'hq-stages-'))
  cleanups.push(() => rm(hq, { recursive: true, force: true }))
  await mkdir(join(hq, 'runs', PLAN), { recursive: true })
  await writeFile(
    join(hq, 'runs', `${PLAN}.md`),
    '| # | Task | Status |\n|---|---|---|\n| T1 | refund | идёт |\n'
  )
  await writeFile(join(hq, 'runs', PLAN, 'report.md'), '# Report\n')
  const core = new PulseCore(':memory:')
  cleanups.push(() => core.close())
  const stages = pulseWorkStages(() => core)
  let at = 1000
  const recorder = createHqWorkStageRecorder({
    enabled: () => true,
    hqPath: () => hq,
    rowsOf: (ids) => taskRowsOf(core, ids),
    isLocked: (key) => taskLockOf(core, key) !== null,
    chainOf: stages.chainOf,
    liveSessionOf: (id) => liveSessionOf(core, id),
    roleOf: (id) => chatRoleOf(core, id),
    leadsOpenPlan: stages.leadsOpenPlan,
    currentName: stages.currentName,
    append: stages.append,
    // Why backwards: the last record is the last written, whatever the clock says.
    now: () => (at -= 1)
  })
  const write = (stage: string, more: Record<string, string> = {}, callerSessionId = A) =>
    recorder.record({ callerSessionId, stage, ...more })
  const count = (): number =>
    Number(core.db.prepare('SELECT COUNT(*) AS n FROM work_stages').get()?.n)
  const handOff = (from: string, to: string): void => {
    core.db
      .prepare(
        "INSERT INTO sessions (session_id, workspace, state, parent_session_id, opened_at, last_activity_at) VALUES (?, ?, 'working', ?, 1, 1)"
      )
      .run(to, 'acme', from)
  }
  return { hq, core, stages, write, count, handOff }
}

it('no chat can accept for the owner, in any spelling, nor straight in the table', async () => {
  const t = await setup()
  for (const word of ['принял', 'Принято', 'Ты  принял', 'accepted', 'ACCEPTED']) {
    await expect(t.write(word)).rejects.toThrow('only the owner accepts')
  }
  expect(() =>
    t.core.db
      .prepare(
        "INSERT INTO work_stages (work, task, stage, at, by) VALUES ('w', '', 'accepted', 1, 'agent')"
      )
      .run()
  ).toThrow()
  expect(t.count()).toBe(0)
})

it('refuses «works» without proof, an empty «what is left» and an unknown stage', async () => {
  const t = await setup()
  await expect(t.write('работает')).rejects.toThrow('needs --evidence')
  await expect(t.write('works', { evidence: '   ' })).rejects.toThrow('--evidence is empty')
  await expect(t.write('works', { evidence: 'готово' })).rejects.toThrow('needs --evidence')
  await expect(t.write('works', { evidence: PROOF, partial: '' })).rejects.toThrow(
    '--partial is empty'
  )
  await expect(t.write('constructor')).rejects.toThrow('a stage is one of')
  await expect(t.write('checking', { report: 'runs/none.md' })).rejects.toThrow('--report')
  await expect(t.write('checking', { report: '../secret.md' })).rejects.toThrow('--report')
  expect(t.count()).toBe(0)
})

it('keeps every step, gives the last one, and adds nothing for the same words again', async () => {
  const t = await setup()
  setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: A, at: 1 })
  await t.write('план', { ask: B })
  await t.write('проверяем')
  await t.write('делаем')
  expect((await t.write('doing')).status).toBe('duplicate')
  await t.write('работает', {
    evidence: PROOF,
    partial: 'phone screen',
    report: join(t.hq, 'runs', PLAN, 'report.md')
  })
  expect(t.count()).toBe(4)
  expect(t.stages.states()).toMatchObject([
    {
      work: PLAN,
      task: 'T1',
      current: { stage: 'works', by: 'agent', sessionId: A, partial: 'phone screen' },
      stages: [{ stage: 'plan' }, { stage: 'checking' }, { stage: 'doing' }, { stage: 'works' }],
      report: `runs/${PLAN}/report.md`,
      ask: B
    }
  ])
  expect(() => t.core.db.exec("UPDATE work_stages SET stage = 'plan'")).toThrow('append-only')
  expect(() => t.core.db.exec('DELETE FROM work_stages')).toThrow('append-only')
})

it('a late report from the chat does not undo the owner’s acceptance; work started again does', async () => {
  const t = await setup()
  await t.write('works', { evidence: PROOF })
  t.stages.append({
    work: `chat:${A}`,
    task: '',
    stage: 'accepted',
    by: 'owner',
    sessionId: null,
    at: 5,
    evidence: null,
    partial: null,
    report: null,
    ask: null,
    note: null
  })
  await expect(t.write('works', { evidence: PROOF })).rejects.toThrow('already accepted')
  expect(t.stages.states()[0].current.stage).toBe('accepted')
  await t.write('doing')
  expect(t.stages.states()[0].current.stage).toBe('doing')
})

it('a chat without a plan and the chat that continued it are one task', async () => {
  const t = await setup()
  await t.write('doing')
  t.handOff(A, B)
  await t.write('checking', {}, B)
  expect(t.stages.states()).toMatchObject([
    { work: `chat:${A}`, task: '', current: { stage: 'checking', sessionId: B } }
  ])
})

it('a chat that handed its row on still writes to the row, under its own id', async () => {
  const t = await setup()
  t.handOff(A, B)
  setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: B, at: 1 })
  await t.write('doing')
  expect(t.stages.states()).toMatchObject([{ work: PLAN, task: 'T1', current: { sessionId: A } }])
})

it('a Lead names the row, and a row or plan that is not there is refused', async () => {
  const t = await setup()
  setChatRole(t.core, { sessionId: A, role: 'lead', at: 1 })
  await expect(t.write('doing')).rejects.toThrow('--task <plan>:<row>')
  await expect(t.write('doing', { task: `${PLAN}:T9` })).rejects.toThrow('there is no row')
  await expect(t.write('doing', { task: '2026-12-26-typo:T1' })).rejects.toThrow('no plan')
  await expect(t.write('doing', { task: 'none' })).rejects.toThrow('holds no row')
  await t.write('doing', { task: `runs/${PLAN}.md:T1` })
  expect(t.stages.states()).toMatchObject([{ work: PLAN, task: 'T1' }])
})

it('a renamed plan keeps the history of its rows, whichever name the chat still uses', async () => {
  const t = await setup()
  const renamed = '2026-12-26-refunds-v2'
  setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: A, at: 1 })
  // Before Orca+ has read the plan there is no lasting id yet.
  await t.write('plan', { ask: B })
  t.core.db
    .prepare(
      "INSERT INTO hq_work (work_id, plan_key, checkpoint, revision) VALUES ('w-1', ?, '', 1)"
    )
    .run(PLAN)
  await t.write('doing')
  await rename(join(t.hq, 'runs', `${PLAN}.md`), join(t.hq, 'runs', `${renamed}.md`))
  await expect(t.write('checking')).rejects.toThrow('if it was renamed')
  // The Lead is faster than the plan sync, then the sync catches up.
  await t.write('checking', { task: `${renamed}:T1` })
  t.core.db.prepare('UPDATE hq_work SET plan_key = ?').run(renamed)
  await t.write('works', { evidence: PROOF })
  expect((await t.write('works', { evidence: PROOF, task: `${renamed}:T1` })).status).toBe(
    'duplicate'
  )
  expect(t.stages.states()).toMatchObject([
    {
      work: renamed,
      task: 'T1',
      ask: B,
      stages: [{ stage: 'plan' }, { stage: 'doing' }, { stage: 'checking' }, { stage: 'works' }]
    }
  ])
  // Another plan that takes the old name starts its own history.
  t.core.db
    .prepare(
      "INSERT INTO hq_work (work_id, plan_key, checkpoint, revision) VALUES ('w-2', ?, '', 1)"
    )
    .run(PLAN)
  expect(t.stages.states().find((state) => state.work === renamed)?.current.stage).toBe('works')
})

it('a worker that holds no row must name it, or say it is on no plan', async () => {
  const t = await setup()
  setChatRole(t.core, { sessionId: A, role: 'worker', at: 1 })
  await expect(t.write('works', { evidence: PROOF })).rejects.toThrow('holds no plan row')
  expect(t.count()).toBe(0)
  await t.write('doing', { task: `${PLAN}:T1` })
  await t.write('doing', { task: 'none' })
  expect(t.stages.states().map((state) => state.work)).toEqual([`chat:${A}`, PLAN])
})
