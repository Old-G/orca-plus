import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hqPlanHasOpenRow, hqPlanRows } from '../../../shared/hq-plan-rows'
import { PulseCore } from './pulse-core'
import { setTaskLock } from './pulse-task-locks'
import { pulseWorks, syncWorks } from './pulse-works'
import { readHqWorkPlans } from './pulse-works-files'

const KEY = '2026-12-10-acme'
const FIRST = 'aaaaaaaa-1111-2222-3333-444444444444'
const SECOND = 'bbbbbbbb-1111-2222-3333-444444444444'
const LOCKED = 'cccccccc-1111-2222-3333-444444444444'

const PLAN = [
  '# LEAD · Acme',
  "Lead chat: chat/lead-acme · Ann's go: «ship the acme rollout»",
  '',
  '| # | Task | Project | Chat | Status / waiting for | Budget $ | Check |',
  '|---|---|---|---|---|---|---|',
  '| T1 (DEV-1) | Build \\| test | Acme_API (read) | aaaaaaaa | DONE | 5 | x |',
  '| T2 | Ship → decisions.md#t2 | web + docs | aaaaaaaa (chat 2) | DONE | 5 | x |',
  '| 1 | Old numbering | Web+ | bbbbbbbb | идёт | 5 | x |',
  '| T3 | Shared address | unknown-repo | web/shared | DONE | 5 | x |',
  '| T1–T4, T6 | moved | — | — | DONE | — | — |',
  '',
  '| Risk | Owner |',
  '|---|---|',
  '| T9 | Ann |'
].join('\n')
const CLOSED = [
  '# Closed chats',
  '| C1 | Scout | web | — | DONE | 5 | x |',
  '| T2 | Ship, first try | web | — | CANCELLED | 5 | x |',
  '',
  '| Name | Count |',
  '|---|---|',
  '| C2 | 4 |'
].join('\n')

const MOVED = '| D1 | Scout first | web | aaaaaaaa | DONE | 5 | x |\n'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((run) => run()))

function setup() {
  let now = 1_800_000_000_000
  const core = new PulseCore(':memory:', { now: () => now, newId: () => 'x' })
  cleanups.push(() => core.close())
  const session = (id: string, address: string, project: string) =>
    core.db
      .prepare(
        `INSERT INTO sessions (session_id, address, workspace, project, state, opened_at, last_activity_at)
         VALUES (?, ?, 'w', ?, 'done', 1, 1)`
      )
      .run(id, address, project)
  session(FIRST, 'web/first', 'acme-api')
  session(SECOND, 'web/shared', 'web')
  session(LOCKED, 'web/shared', 'web')
  setTaskLock(core, { plan: KEY, row: 'T2', sessionId: LOCKED, at: 1 })
  return { core, tick: () => (now += 1000) }
}
const file = (text: string, ...closedTexts: string[]) => ({
  key: KEY,
  path: `/runs/${KEY}.md`,
  text,
  closedTexts,
  mtime: 1_800_000_000_000
})

describe('work card tasks (P1)', () => {
  it('gives every plan row its task, project and chat, moved rows included', () => {
    const { core } = setup()
    syncWorks(core, [file(PLAN, CLOSED)])
    const tasks = pulseWorks(() => core).get(KEY)?.tasks
    expect(
      tasks?.map((t) => [t.id, t.task, t.project, t.chatProject, t.sessionId, t.done])
    ).toEqual([
      ['C1', 'Scout', 'web', null, null, true],
      ['T2', 'Ship', 'web + docs', 'web', LOCKED, true],
      ['T1 (DEV-1)', 'Build | test', 'Acme_API (read)', 'acme-api', FIRST, true],
      ['1', 'Old numbering', 'Web+', 'web', SECOND, false],
      ['T3', 'Shared address', 'unknown-repo', null, null, true]
    ])
  })

  it('leads an open row to the chat that goes on with it, a finished one to the chat that did it', () => {
    const { core } = setup()
    const chatOf = (id: string) =>
      pulseWorks(() => core)
        .get(KEY)
        ?.tasks.find((task) => task.id === id)?.sessionId
    core.db
      .prepare('UPDATE sessions SET parent_session_id = ? WHERE session_id = ?')
      .run(SECOND, LOCKED)
    syncWorks(core, [file(PLAN, MOVED)])
    expect([chatOf('D1'), chatOf('1'), chatOf('T3')]).toEqual([FIRST, LOCKED, LOCKED])
    core.db
      .prepare('UPDATE sessions SET parent_session_id = ? WHERE session_id = ?')
      .run(FIRST, SECOND)
    syncWorks(core, [file(PLAN, MOVED)])
    expect([chatOf('D1'), chatOf('1')]).toEqual([FIRST, LOCKED])
  })

  it('takes only closed rows from the archives, and the plan over an archive', () => {
    const { core } = setup()
    const replaced = [
      '| D1 | Old scope | web | — | waits for a go | 5 | x |',
      '| D2 | Closed before | web | — | DONE | 5 | x |',
      '| 1 | Old numbering | web | — | DONE | 5 | x |'
    ].join('\n')
    const later = '| D2 | Closed before | web | — | идёт | 5 | x |'
    syncWorks(core, [file(PLAN, replaced, later)])
    const tasks = pulseWorks(() => core).get(KEY)?.tasks
    expect(tasks?.map((t) => [t.id, t.done])).toEqual([
      ['D2', true],
      ['1', false],
      ['T1 (DEV-1)', true],
      ['T2', true],
      ['T3', true]
    ])
  })

  it('leaves the rows that close chats as they were, and a work with any open row is not done', () => {
    const { core } = setup()
    expect(hqPlanRows(PLAN).map((row) => row.id)).toEqual(['T2', 'T3'])
    expect(hqPlanHasOpenRow(PLAN)).toBe(true)
    syncWorks(core, [file(PLAN, CLOSED)])
    const card = pulseWorks(() => core).get(KEY)
    expect(card?.rows.map((row) => row.id)).toEqual(['T2', 'T3'])
    // «1» is open: it closes no chat, and the work is not done while it waits (SW1).
    expect(card?.state).toBe('going')
    syncWorks(core, [file(PLAN.replace('| идёт |', '| DONE |'), CLOSED)])
    expect(pulseWorks(() => core).get(KEY)?.stateWhy).toBe('все строки DONE')
    const unsaid = '| # | Task | Chat |\n|---|---|---|\n| S1 | Next | bbbbbbbb |'
    syncWorks(core, [file(`${PLAN.replace('| идёт |', '| DONE |')}\n\n${unsaid}`, CLOSED)])
    expect(pulseWorks(() => core).get(KEY)?.state).toBe('going')
  })

  it('does not call a work done while a later table of its plan has an open row (SW1)', () => {
    const { core } = setup()
    const later = '| # | Task | Chat | Status |\n|---|---|---|---|\n| S1 | Next | bbbbbbbb | идёт |'
    syncWorks(core, [file(`${PLAN}\n\n${later}`, CLOSED)])
    const card = pulseWorks(() => core).get(KEY)
    expect(card?.rows.map((row) => [row.id, row.done])).toEqual([
      ['T2', true],
      ['T3', true],
      ['S1', false]
    ])
    expect(card?.state).toBe('going')
  })

  it('keeps updated_at when only the tasks changed, also over a card stored without them', () => {
    const { core, tick } = setup()
    syncWorks(core, [file(PLAN)])
    const stamp = () => core.db.prepare('SELECT updated_at, card FROM works').get()
    const first = stamp()
    core.db.prepare("UPDATE works SET card = json_remove(card, '$.tasks')").run()
    expect(pulseWorks(() => core).get(KEY)?.tasks).toEqual([])
    tick()
    expect(syncWorks(core, [file(PLAN)]).written).toBe(1)
    expect(stamp()).toEqual(first)
    tick()
    syncWorks(core, [file(PLAN.replace('| web/shared | DONE', '| web/shared | идёт'))])
    expect(stamp()?.updated_at).toBe(Number(first?.updated_at) + 2000)
  })

  it('reads the closed rows of a plan from its folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'work-tasks-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, `${KEY}.md`), PLAN)
    writeFileSync(join(dir, 'other.md'), '# Notes')
    mkdirSync(join(dir, KEY))
    writeFileSync(join(dir, KEY, 'itogi.md'), CLOSED)
    writeFileSync(join(dir, KEY, 'decisions.md'), MOVED)
    const files = await readHqWorkPlans(dir)
    expect(Object.fromEntries(files.map((f) => [f.key, f.closedTexts]))).toEqual({
      [KEY]: [MOVED, CLOSED],
      other: ['', '']
    })
  })
})
