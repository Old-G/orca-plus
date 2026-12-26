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
import { linkChat } from '../orca-plus/pulse/pulse-chat-links'
import { pulseWorks } from '../orca-plus/pulse/pulse-works'
import { pulseWorkStages } from '../orca-plus/pulse/pulse-work-stages'
import { createHqTaskLock } from './hq-task-lock'
import { hqPlanMeeter } from './register-hq-task-events'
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
  let at = 1000
  /** Runs once, right after a plan was met. */
  const once: { met: (() => Promise<void>) | null } = { met: null }
  const meet = hqPlanMeeter({
    hqPath: () => hq,
    stages: () => stages,
    sync: (runsDir) => works.syncFromRuns(runsDir)
  })
  const meetPlan = async (plan: string) => {
    await meet(plan)
    const { met } = once
    once.met = null
    await met?.()
  }
  const locks = createHqTaskLock({
    store: () => ({
      taskLockOf: (key) => taskLockOf(core, key),
      setTaskLock: (lock) => setTaskLock(core, lock),
      planIdOf: stages.planIdOf,
      planNameOf: stages.planNameOf
    }),
    meetPlan,
    getSession: () => null
  })
  const recorder = createHqWorkStageRecorder({
    enabled: () => true,
    hqPath: () => hq,
    rowsOf: (ids) => taskRowsOf(core, ids),
    isLocked: (key) => taskLockOf(core, key) !== null,
    chainOf: stages.chainOf,
    liveSessionOf: (id) => liveSessionOf(core, id),
    roleOf: (id) => chatRoleOf(core, id),
    leadsOpenPlan: stages.leadsOpenPlan,
    startedByChat: stages.startedByChat,
    meetPlan,
    planIdOf: stages.planIdOf,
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
  return { hq, once, core, stages, works, locks, write, count, handOff }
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
  // Progress groups a closed chat without a plan by this.
  t.core.db
    .prepare(
      "INSERT INTO sessions (session_id, workspace, project, worktree_id, state, opened_at, last_activity_at) VALUES (?, 'w', 'acme', 'repo-1::/repos/acme', 'closed', 1, 1)"
    )
    .run(A)
  expect(t.stages.states()[0]).toMatchObject({ chatProject: 'acme', chatRepoId: 'repo-1' })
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

it('--task finds a row in any table of the plan and among the closed ones, as Progress does', async () => {
  const t = await setup()
  const more =
    '\n## Second wave\n\n| # | Task | Status |\n|---|---|---|\n| T2 | invoices | идёт |\n| T3 (DEV-1) | letters | идёт |\n| T4 (DEV-2) | a | идёт |\n| T4 (DEV-3) | b | идёт |\n'
  await writeFile(join(t.hq, 'runs', `${PLAN}.md`), PLAN_TEXT + more)
  await writeFile(
    join(t.hq, 'runs', PLAN, 'decisions.md'),
    '| T5 | closed | DONE |\n| T6 | replaced | идёт |\n'
  )
  for (const row of ['T1', 'T2', 'T3', 'T5']) {
    expect((await t.write('doing', { task: `${PLAN}:${row}` })).status).toBe('written')
  }
  // T4 is two rows, T6 an open row of a replaced plan, T9 none.
  for (const row of ['T4', 'T6', 'T9']) {
    await expect(t.write('doing', { task: `${PLAN}:${row}` })).rejects.toThrow('there is no row')
  }
})

it('--task finds a row when the first table of the plan has no row ids', async () => {
  const t = await setup()
  const people = '| Who | Asked | Status |\n|---|---|---|\n| Ann | refund | ждёт |\n\n'
  await writeFile(join(t.hq, 'runs', `${PLAN}.md`), PLAN_TEXT.replace('| # |', `${people}| # |`))
  await t.write('doing', { task: `${PLAN}:T1` })
  expect(t.stages.states()).toMatchObject([{ work: PLAN, task: 'T1' }])
  await expect(t.write('doing', { task: `${PLAN}:Ann` })).rejects.toThrow('there is no row')
})

it('a chat reports on the plan its row is in, though another plan has that name now', async () => {
  const t = await setup()
  const runs = join(t.hq, 'runs')
  const renamed = '2026-12-26-refunds-v2'
  setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: A, at: 1 })
  await t.write('plan')
  await rename(join(runs, `${PLAN}.md`), join(runs, `${renamed}.md`))
  await writeFile(join(runs, `${PLAN}.md`), PLAN_TEXT)
  // Neither chat waits for the background read; B took its row after the new file was made.
  setTaskLock(t.core, { plan: PLAN, row: 'T2', sessionId: B, at: Date.now() + 1000 })
  await t.write('doing', {}, B)
  await t.write('checking')
  expect(t.stages.states()).toMatchObject([
    { work: renamed, task: 'T1', stages: [{ stage: 'plan' }, { stage: 'checking' }] },
    { work: PLAN, task: 'T2', stages: [{ stage: 'doing' }] }
  ])
})

it('plans of one name in two HQ folders are two plans, and going back brings the first one back', async () => {
  const t = await setup()
  const first = join(t.hq, 'runs')
  const second = join(t.hq, 'other', 'runs')
  await mkdir(second, { recursive: true })
  await writeFile(join(second, `${PLAN}.md`), PLAN_TEXT)
  const idOf = () =>
    t.core.db.prepare('SELECT work_id FROM hq_work WHERE plan_key = ?').get(PLAN)?.work_id
  setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: A, at: 1 })
  await t.write('plan')
  const id = idOf()
  await t.works.syncFromRuns(second)
  expect(idOf()).not.toBe(id)
  expect(taskLockOf(t.core, { plan: PLAN, row: 'T1' })).toBeNull()
  await t.works.syncFromRuns(first)
  expect(idOf()).toBe(id)
  expect(taskLockOf(t.core, { plan: PLAN, row: 'T1' })?.sessionId).toBe(A)
})

it('two reads of the plans at once run in turn: the older one never lands last', async () => {
  const t = await setup()
  const runs = join(t.hq, 'runs')
  await t.works.syncFromRuns(runs)
  const reads: Promise<unknown>[] = [t.works.syncFromRuns(runs)]
  await rename(join(runs, `${PLAN}.md`), join(runs, 'renamed.md'))
  // The window and the mirror each open the database themselves.
  reads.push(pulseWorks(() => t.core).syncFromRuns(runs))
  await Promise.all(reads)
  expect(t.core.db.prepare('SELECT plan_key FROM hq_work').all()).toEqual([{ plan_key: 'renamed' }])
})

it('a launch holds the row of the plan it named, though the name goes to another plan twice', async () => {
  const t = await setup()
  const runs = join(t.hq, 'runs')
  const file = (name: string) => join(runs, `${name}.md`)
  const swap = async () => {
    await rename(file(PLAN), file('swap'))
    await rename(file('other'), file(PLAN))
    await rename(file('swap'), file('other'))
  }
  await writeFile(file('other'), PLAN_TEXT)
  await t.works.syncFromRuns(runs)
  // Unread yet when the row is claimed, then unread again when the started chat is bound.
  await swap()
  const key = { plan: PLAN, row: 'T1' }
  await t.locks.meetPlan(PLAN)
  const claimed = t.locks.claim({ ...key, callerSessionId: null })
  if (!claimed.taken) {
    throw new Error('the row is free')
  }
  await swap()
  await t.locks.meetPlan(PLAN)
  expect(t.locks.claim({ ...key, plan: 'other', callerSessionId: null }).taken).toBe(false)
  expect(t.locks.bind({ ...key, ticket: claimed.ticket, sessionId: A }).bound).toBe(true)
  await t.works.syncFromRuns(runs)
  expect(taskLockOf(t.core, { plan: 'other', row: 'T1' })?.sessionId).toBe(A)
  expect(taskLockOf(t.core, key)).toBeNull()
})

it('a stage is not written to a plan that took the name while the report was checked', async () => {
  const t = await setup()
  const runs = join(t.hq, 'runs')
  setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: A, at: 1 })
  for (const [to, task] of [
    ['named', { task: `${PLAN}:T1` }],
    ['own', {}]
  ] as const) {
    const swap = async () => {
      await rename(join(runs, `${PLAN}.md`), join(runs, `${to}.md`))
      await writeFile(join(runs, `${PLAN}.md`), PLAN_TEXT)
      await t.works.syncFromRuns(runs)
      setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: A, at: Date.now() + 1000 })
    }
    // The first read of the plan finds the row; the name changes hands after it.
    t.once.met = async () => {
      t.once.met = swap
    }
    await expect(t.write('plan', task)).rejects.toThrow('another plan')
  }
  expect(t.count()).toBe(0)
})

it('a plan saved by replacing it while another HQ folder was on is the same plan on return', async () => {
  const t = await setup()
  const first = join(t.hq, 'runs')
  const second = join(t.hq, 'other', 'runs')
  await mkdir(second, { recursive: true })
  await writeFile(join(second, `${PLAN}.md`), PLAN_TEXT)
  setTaskLock(t.core, { plan: PLAN, row: 'T1', sessionId: A, at: 1 })
  await t.write('plan')
  const id = t.stages.planIdOf(PLAN)
  await t.works.syncFromRuns(second)
  const other = t.stages.planIdOf(PLAN)
  await writeFile(join(first, 'saved'), PLAN_TEXT)
  await rename(join(first, 'saved'), join(first, `${PLAN}.md`))
  await t.works.syncFromRuns(first)
  expect(t.stages.planIdOf(PLAN)).toBe(id)
  expect(taskLockOf(t.core, { plan: PLAN, row: 'T1' })?.sessionId).toBe(A)
  expect(t.stages.states().map((state) => state.work)).toEqual([PLAN])
  await t.works.syncFromRuns(second)
  expect(t.stages.planIdOf(PLAN)).toBe(other)
})

it('a launch on a known plan under another name holds its row, also while its Lead line is away', async () => {
  const t = await setup()
  const runs = join(t.hq, 'runs')
  const file = (name: string) => join(runs, `${name}.md`)
  await writeFile(file('other'), PLAN_TEXT)
  await t.works.syncFromRuns(runs)
  const id = t.stages.planIdOf('other')
  await rename(file(PLAN), file('moved'))
  await rename(file('other'), file(PLAN))
  await writeFile(file(PLAN), PLAN_TEXT.replace('Lead chat', 'Note'))
  const key = { plan: PLAN, row: 'T1' }
  await t.locks.meetPlan(PLAN)
  const claimed = t.locks.claim({ ...key, callerSessionId: null })
  await writeFile(file(PLAN), PLAN_TEXT)
  await t.locks.meetPlan(PLAN)
  expect(
    claimed.taken && t.locks.bind({ ...key, ticket: claimed.ticket, sessionId: A }).bound
  ).toBe(true)
  await t.works.syncFromRuns(runs)
  expect(t.stages.planIdOf(PLAN)).toBe(id)
  expect(taskLockOf(t.core, key)?.sessionId).toBe(A)
  expect(taskLockOf(t.core, { plan: 'moved', row: 'T1' })).toBeNull()
})

it('a row stays claimed when its plan gets its first id while the chat starts', async () => {
  const t = await setup()
  const path = join(t.hq, 'runs', `${PLAN}.md`)
  await writeFile(path, PLAN_TEXT.replace('Lead chat', 'Note'))
  const key = { plan: PLAN, row: 'T1' }
  await t.locks.meetPlan(PLAN)
  expect(t.locks.claim({ ...key, callerSessionId: null }).taken).toBe(true)
  await writeFile(path, PLAN_TEXT)
  await t.locks.meetPlan(PLAN)
  expect(t.stages.planIdOf(PLAN)).not.toBeNull()
  expect(t.locks.claim({ ...key, callerSessionId: null })).toMatchObject({ reason: 'starting' })
})
