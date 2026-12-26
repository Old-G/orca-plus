// Custom build (hq-work-stages, P2): a stage is recorded for the right task, append-only, and never says
// more than was proved: «works» without proof and «accepted» by a chat are refused.
import { mkdtemp, mkdir, rename, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { chatRoleOf, setChatRole } from '../orca-plus/pulse/pulse-chat-links'
import { liveSessionOf } from '../orca-plus/pulse/pulse-chat-chain'
import { setTaskLock, taskRowsOf } from '../orca-plus/pulse/pulse-task-locks'
import { linkChat } from '../orca-plus/pulse/pulse-chat-links'
import { pulseWorks } from '../orca-plus/pulse/pulse-works'
import { hqPlanFileId } from '../orca-plus/pulse/pulse-works-files'
import { pulseWorkStages } from '../orca-plus/pulse/pulse-work-stages'
import { createHqWorkStageRecorder } from './hq-work-stage-record'

const PLAN = '2026-12-26-refunds'
const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const PLAN_TEXT =
  '# Refunds\n\nLead chat: chat/lead-refunds\n\n| # | Task | Status |\n|---|---|---|\n| T1 | refund | идёт |\n'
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
  await writeFile(join(hq, 'runs', `${PLAN}.md`), PLAN_TEXT)
  await writeFile(join(hq, 'runs', PLAN, 'report.md'), '# Report\n')
  const core = new PulseCore(':memory:')
  cleanups.push(() => core.close())
  const stages = pulseWorkStages(() => core)
  const works = pulseWorks(() => core)
  let now = 1000
  const at = { hq }
  const recorder = createHqWorkStageRecorder({
    enabled: () => true,
    hqPath: () => at.hq,
    rowsOf: (ids) => taskRowsOf(core, ids),
    isLocked: stages.lockHolds,
    chainOf: stages.chainOf,
    liveSessionOf: (id) => liveSessionOf(core, id),
    roleOf: (id) => chatRoleOf(core, id),
    leadsOpenPlan: stages.leadsOpenPlan,
    startedByChat: stages.startedByChat,
    meetPlan: async (plan) => {
      const runs = join(at.hq, 'runs')
      if (!stages.knowsPlan(plan, await hqPlanFileId(join(runs, `${plan}.md`)))) {
        await works.syncFromRuns(runs)
      }
    },
    append: stages.append,
    // Why backwards: the last record is the last written, whatever the clock says.
    now: () => (now -= 1),
    factsOf: stages.facts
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
  const sync = () => works.syncFromRuns(join(at.hq, 'runs'))
  return { hq, at, core, stages, recorder, sync, write, count, handOff }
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
    hq: null,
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

it('a renamed plan keeps the history of its rows; a new plan under the old name starts its own', async () => {
  const t = await setup()
  const file = (name: string): string => join(t.hq, 'runs', `${name}.md`)
  const renamed = '2026-12-26-refunds-v2'
  setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: A, at: 1 })
  // Neither the first record nor the rename waits for the background read of the plans.
  await t.write('plan', { ask: B })
  await rename(file(PLAN), file(renamed))
  await expect(t.write('checking')).rejects.toThrow('if it was renamed')
  await t.write('checking', { task: `${renamed}:T1` })
  await writeFile(file(PLAN), PLAN_TEXT)
  await t.write('doing', { task: `${PLAN}:T1` })
  expect(t.stages.states()).toMatchObject([
    { work: PLAN, task: 'T1', ask: null, stages: [{ stage: 'doing' }] },
    { work: renamed, task: 'T1', ask: B, stages: [{ stage: 'plan' }, { stage: 'checking' }] }
  ])
})

it('a chat another chat started without a row must name it, or say it is on no plan', async () => {
  const t = await setup()
  // No role is stored for a brief launched with `--task none`; the link to its parent is.
  linkChat(t.core, { sessionId: A, parentSessionId: B, via: 'launch', at: 1 })
  await expect(t.write('works', { evidence: PROOF })).rejects.toThrow('holds no plan row')
  expect(t.count()).toBe(0)
  await t.write('doing', { task: `${PLAN}:T1` })
  await t.write('doing', { task: 'none' })
  expect(t.stages.states().map((state) => state.work)).toEqual([`chat:${A}`, PLAN])
})

it('the plans come with every Lead that led them, the past ones too', async () => {
  const t = await setup()
  setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: B, at: 1 })
  await t.write('делаем', {}, B)
  t.core.db.prepare('UPDATE hq_work SET lead = ? WHERE plan_key = ?').run(A, PLAN)
  t.handOff(B, A)
  const [work] = t.stages.works()
  expect(work).toMatchObject({ key: PLAN, leads: [A, B] })
  expect(work.tasks.map((task) => task.id)).toEqual(['T1'])
  t.core.db.prepare('UPDATE works SET gone_at = 1').run()
  expect(t.stages.works()).toEqual([])
})

it('--task none beats the row the chat holds, and the row of the chat it continued', async () => {
  const t = await setup()
  setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: A, at: 1 })
  t.handOff(A, B)
  await t.write('works', { evidence: PROOF, task: 'none' })
  await t.write('doing', { task: ' None ' }, B)
  expect(t.stages.states()).toMatchObject([{ work: `chat:${A}`, task: '' }])
  await t.write('checking')
  expect(t.stages.states()).toMatchObject([
    { work: PLAN, task: 'T1', stages: [{ stage: 'checking' }] },
    { work: `chat:${A}` }
  ])
})

it.each([
  ['before the next read of the plans', false],
  ['after it', true]
])(
  'a new plan put under a renamed plan’s name %s takes neither its history nor its chat',
  async (_, seen) => {
    const t = await setup()
    const file = (name: string): string => join(t.hq, 'runs', `${name}.md`)
    const renamed = '2026-12-26-refunds-v2'
    setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: A, at: 1 })
    await t.write('works', { evidence: PROOF, report: `runs/${PLAN}/report.md` })
    await rename(file(PLAN), file(renamed))
    if (seen) {
      await t.sync()
    }
    await writeFile(file(PLAN), PLAN_TEXT)
    await expect(t.write('doing')).rejects.toThrow('now it is another plan')
    expect(t.count()).toBe(1)
    await t.write('plan', { task: `${PLAN}:T1` }, B)
    const { tasks, works } = t.recorder.facts()
    expect(tasks).toMatchObject([
      { work: PLAN, report: null, stages: [{ stage: 'plan' }] },
      { work: renamed, report: `runs/${PLAN}/report.md`, stages: [{ stage: 'works' }] }
    ])
    expect(works.find((work) => work.key === PLAN)?.tasks).toMatchObject([{ sessionId: null }])
    // The plan that gets its own name back gets its chat back too.
    await rm(file(PLAN))
    await rename(file(renamed), file(PLAN))
    await t.write('checking')
    expect(t.recorder.facts().tasks[0]).toMatchObject({
      work: PLAN,
      stages: [{ stage: 'works' }, { stage: 'checking' }]
    })
  }
)

it('a plan saved by replacing its file is still the same plan', async () => {
  const t = await setup()
  const path = join(t.hq, 'runs', `${PLAN}.md`)
  setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: A, at: 1 })
  await t.write('plan')
  await writeFile(`${path}.tmp`, `${PLAN_TEXT}\nmore\n`)
  await rename(`${path}.tmp`, path)
  await t.write('doing')
  expect(t.stages.states()).toMatchObject([
    { work: PLAN, stages: [{ stage: 'plan' }, { stage: 'doing' }] }
  ])
})

it('Progress shows only the HQ folder that is set, also for plans of one name', async () => {
  const t = await setup()
  const other = await mkdtemp(join(tmpdir(), 'hq-other-'))
  cleanups.push(() => rm(other, { recursive: true, force: true }))
  await mkdir(join(other, 'runs'))
  await writeFile(join(other, 'runs', `${PLAN}.md`), PLAN_TEXT)
  await t.write('checking', { task: `${PLAN}:T1`, report: `runs/${PLAN}/report.md` })
  await t.write('doing', {}, B)
  t.at.hq = other
  await t.sync()
  expect(t.recorder.facts()).toMatchObject({ tasks: [], works: [{ key: PLAN }] })
  await t.write('plan', { task: `${PLAN}:T1` })
  expect(t.recorder.facts().tasks).toMatchObject([{ work: PLAN, stages: [{ stage: 'plan' }] }])
  t.at.hq = t.hq
  await t.sync()
  expect(t.recorder.facts().tasks).toMatchObject([
    { work: `chat:${B}` },
    { work: PLAN, report: `runs/${PLAN}/report.md`, stages: [{ stage: 'checking' }] }
  ])
  t.at.hq = ''
  expect(t.recorder.facts()).toEqual({ tasks: [], works: [] })
})
