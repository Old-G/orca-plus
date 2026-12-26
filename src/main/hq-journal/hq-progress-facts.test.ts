// Custom build (P2g): Progress is about the HQ folder set now; plans of the one before are kept, not shown.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { HQ_PROGRESS_KEEPS_SINCE } from '../../shared/hq-work-done'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { pulseWorkStages } from '../orca-plus/pulse/pulse-work-stages'
import { pulseWorks } from '../orca-plus/pulse/pulse-works'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { provideHqSessions } from '../hq-sessions/hq-sessions'
import { readHqProgressFacts, readHqProgressNext, readHqProgressSince } from './hq-progress-facts'

const OLD = '2026-12-26-refunds'
const NEW = '2026-12-27-invoices'
const NEXT = '2026-12-28-parcels'
const CHAT = '11111111-1111-4111-8111-111111111111'
const LEAD = '22222222-2222-4222-8222-222222222222'

let root: string
let core: PulseCore
let hqPath: string | null

const stages = pulseWorkStages(() => core)
const runs = (hq: string): string => join(root, hq, 'runs')

async function writePlan(hq: string, plan: string): Promise<void> {
  await mkdir(runs(hq), { recursive: true })
  await writeFile(
    join(runs(hq), `${plan}.md`),
    '# Plan\n\nLead chat: chat/lead-acme\n\n| # | Task | Status |\n|---|---|---|\n| T1 | a | идёт |\n'
  )
  await pulseWorks(() => core).syncFromRuns(runs(hq))
}

function record(work: string, task: string): void {
  stages.append({
    work,
    task,
    stage: 'doing',
    by: 'agent',
    sessionId: CHAT,
    at: 1,
    evidence: null,
    partial: null,
    report: null,
    ask: null,
    note: null
  })
}

// Only what the reader asks the runtime for.
const runtime = {
  pulseWorkStages: () => stages,
  pulseChatEvents: () => ({ openedBy: () => new Map([[LEAD, true]]) }),
  parts: {
    host: {
      openedAgentSessionRecordStore: () => null,
      requireStore: () => ({ getSettings: () => ({ hqPath }) })
    }
  }
} as unknown as OrcaRuntimeService

async function read() {
  const facts = await readHqProgressFacts(runtime)
  return {
    works: facts.works.map((work) => work.key),
    tasks: facts.tasks.map((task) => task.work).toSorted(),
    chats: facts.chats
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hq-facts-'))
  core = new PulseCore(':memory:')
  await writePlan('hq', OLD)
  // `hq-2` starts with the other folder's name: a plain prefix would take its plans too.
  await writePlan('hq-2', NEW)
  record(OLD, 'T1')
  record(NEW, 'T1')
  record(`chat:${CHAT}`, '')
})

afterEach(async () => {
  provideHqSessions(null)
  core.close()
  await rm(root, { recursive: true, force: true })
})

it('shows only the plans and records of the HQ folder set now; going back brings the others back', async () => {
  hqPath = join(root, 'hq-2')
  expect(await read()).toMatchObject({ works: [NEW], tasks: [NEW, `chat:${CHAT}`] })
  hqPath = join(root, 'hq')
  expect(await read()).toMatchObject({ works: [OLD], tasks: [OLD, `chat:${CHAT}`] })
})

it('reads the folder with a slash at its end, and answers when none is set', async () => {
  hqPath = join(root, 'hq') + sep
  expect((await read()).works).toEqual([OLD])
  hqPath = null
  expect(await read()).toMatchObject({ works: [], tasks: [`chat:${CHAT}`] })
})

it('keeps a record whose plan was not read yet', async () => {
  hqPath = join(root, 'hq')
  record('2026-12-28-new', 'T1')
  expect((await read()).tasks).toContain('2026-12-28-new')
})

it('a chat of a plan in the other folder does not turn into a chat without a plan', async () => {
  hqPath = join(root, 'hq-2')
  core.db
    .prepare(
      "INSERT INTO sessions (session_id, workspace, state, opened_at, last_activity_at) VALUES (?, 'w', 'working', ?, ?)"
    )
    .run(LEAD, HQ_PROGRESS_KEEPS_SINCE, HQ_PROGRESS_KEEPS_SINCE)
  core.db.prepare('UPDATE hq_work SET lead = ? WHERE plan_key = ?').run(LEAD, OLD)
  expect((await read()).chats).toMatchObject([{ first: LEAD, planned: true }])
})

it('sends a phone only the plans that changed since the stamps it names (P7a)', async () => {
  hqPath = join(root, 'hq')
  const { works } = await readHqProgressFacts(runtime)
  const first = await readHqProgressSince(runtime, { known: [], chats: [] })
  expect(first.plans.map(({ work }) => work)).toEqual(works)
  const known = first.plans.map(({ stamp }) => stamp)
  const again = async () => (await readHqProgressSince(runtime, { known, chats: [] })).plans
  expect(await again()).toEqual(known.map((stamp) => ({ stamp })))
  core.db.prepare("UPDATE works SET card = json_set(card, '$.title', 'Renamed')").run()
  expect(await again()).toMatchObject([{ work: { key: OLD, title: 'Renamed' } }])
})

it('names a new plan and leaves out a gone one, also to a phone that held them before a restart', async () => {
  hqPath = join(root, 'hq')
  const ask = (known: string[]) => readHqProgressSince(runtime, { known, chats: [] })
  const known = (await ask([])).plans.map(({ stamp }) => stamp)
  await writePlan('hq', NEXT)
  const both = (await ask(known)).plans
  expect(both.map(({ work }) => work?.key).toSorted()).toEqual([NEXT, undefined])
  // A restarted Mac remembers nothing of the phone: the same database, opened again.
  const file = join(root, 'pulse.db')
  core.db.prepare('VACUUM INTO ?').run(file)
  core.close()
  core = new PulseCore(file)
  const stamps = both.map(({ stamp }) => stamp)
  expect((await ask(stamps)).plans).toEqual(stamps.map((stamp) => ({ stamp })))
  core.db.prepare('DELETE FROM works WHERE key = ?').run(OLD)
  expect((await ask(stamps)).plans).toEqual([{ stamp: both.find(({ work }) => work)?.stamp }])
})

it('sends a phone the handoffs behind its open chats only, and a loop of them ends', async () => {
  const add = core.db.prepare(
    "INSERT INTO sessions (session_id, parent_session_id, workspace, state, opened_at, last_activity_at) VALUES (?, ?, 'w', 'done', 1, 1)"
  )
  const steps = [
    ['c3', 'c2'],
    ['c2', 'c1'],
    ['other', 'c1'],
    ['x', 'y'],
    ['y', 'x']
  ]
  steps.forEach(([id, from]) => add.run(id, from))
  const { continues } = await readHqProgressSince(runtime, { known: [], chats: ['c3', 'x'] })
  expect(continues.map((step) => [step.sessionId, step.fromSessionId]).toSorted()).toEqual([
    ['c2', 'c1'],
    ['c3', 'c2'],
    ['x', 'y'],
    ['y', 'x']
  ])
})

it('names the chat the work went on in as the Mac does, and never starts the sweep for it (P7b)', async () => {
  const steps = [
    { sessionId: 'c3', fromSessionId: 'c2' },
    { sessionId: 'c2', fromSessionId: 'c1' }
  ]
  const asked: unknown[] = []
  const provide = (sweep: () => Promise<unknown>): void =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the list is read.
    provideHqSessions({
      sweep: (options: unknown) => {
        asked.push(options)
        return sweep()
      }
    } as never)
  const host = {
    pulseChats: () => ({ list: () => ({ links: [], continues: steps }) })
  } as unknown as OrcaRuntimeService
  const next = (id: string) => readHqProgressNext(host, id)
  provide(async () => ({
    sessions: [
      { sessionId: 'c1', name: 'First', wentOnIn: 'c2' },
      { sessionId: 'c2', name: 'Second', handedOffTo: 'c3', wentOnIn: 'c1' },
      { sessionId: 'c3', name: null }
    ]
  }))
  expect(await next('c1')).toEqual({ sessionId: 'c2', name: 'Second' })
  expect(await next('c2')).toEqual({ sessionId: 'c3', name: null })
  expect(await next('c3')).toBeNull()
  expect(asked).toEqual([{}, {}, {}])
  provide(() => Promise.reject(new Error('not ready')))
  expect(await next('c1')).toEqual({ sessionId: 'c3', name: null })
  provideHqSessions(null)
  expect(await next('c1')).toEqual({ sessionId: 'c3', name: null })
})
