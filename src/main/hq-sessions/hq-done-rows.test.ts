// Custom build (hq-organism, B1 29.11): which chats a DONE row of the plan frees.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hqPlanRowDone, hqPlanRows } from '../../shared/hq-plan-rows'
import { hqDoneRowChats, hqDoneRowChatsOf, hqReadDoneRowChats } from './hq-done-rows'

const PLAN = [
  '# LEAD · test',
  'Lead chat: `chat/lead-x` (abc)',
  '',
  '| # | Task | Project | Chat | Status / waiting for | Budget $ | Check (pass/fail command) |',
  '|---|---|---|---|---|---|---|',
  '| T1 | first | acme | aaaa1111 | DONE: PR #1 влит | 4 | `run: true` |',
  '| T2 | second \\| piped | acme | bbbb2222 | идёт | 4 | `run: true` |',
  '| T3 | third | acme | — | ждёт: T2 | 4 | `run: true` |',
  '| T4 | fourth | acme | cccc3333 | ✅ отменён | 4 | |',
  '',
  '| # | Other table | Status |',
  '| T9 | not read | DONE |'
].join('\n')

describe('hqPlanRows (B1)', () => {
  it('reads id, task, chat and status of the first plan table', () => {
    const rows = hqPlanRows(PLAN)
    expect(rows.map((row) => `${row.id}:${row.status}`)).toEqual([
      'T1:DONE: PR #1 влит',
      'T2:идёт',
      'T3:ждёт: T2',
      'T4:✅ отменён'
    ])
    expect(rows[1]).toMatchObject({ task: 'second \\| piped', chat: 'bbbb2222' })
  })

  it('tells a done status as the plan compactor does', () => {
    expect(['DONE: x', '✅', 'влит', 'Отменён', 'CANCELLED'].every(hqPlanRowDone)).toBe(true)
    expect(['идёт', 'ждёт: DONE T1', 'NEEDS DECISION', ''].some(hqPlanRowDone)).toBe(false)
  })
})

describe('hqDoneRowChats (B1)', () => {
  const plan = (name: string) => (name === '2026-11-29-x' ? PLAN : null)
  const same = (id: string) => id

  it('frees a chat whose rows are all DONE, not one with an open row or an unknown plan', () => {
    const done = hqDoneRowChats(
      [
        { plan: '2026-11-29-x', row: 'T1', sessionId: 'a' },
        { plan: '2026-11-29-x', row: 'T4', sessionId: 'a' },
        { plan: '2026-11-29-x', row: 'T1', sessionId: 'b' },
        { plan: '2026-11-29-x', row: 'T2', sessionId: 'b' },
        { plan: '2026-11-29-x', row: 'T7', sessionId: 'c' },
        { plan: '2026-11-29-gone', row: 'T1', sessionId: 'd' }
      ],
      plan,
      same
    )
    expect([...done]).toEqual(['a'])
  })

  it('follows a row holder through its handoff to the live chat', () => {
    const done = hqDoneRowChats(
      [{ plan: '2026-11-29-x', row: 'T1', sessionId: 'old' }],
      plan,
      (id) => (id === 'old' ? 'new' : id)
    )
    expect([...done]).toEqual(['new'])
  })
})

describe('hqReadDoneRowChats (B1)', () => {
  let root: string | null = null
  afterEach(async () => {
    if (root) {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('strict: a locked plan that cannot be read fails the read, not «not finished» (Codex r2 08.12)', async () => {
    root = await mkdtemp(join(tmpdir(), 'hq-done-rows-'))
    await mkdir(join(root, 'runs'))
    const locks = [{ plan: '2026-11-29-gone', row: 'T1', sessionId: 'a' }]
    await expect(hqReadDoneRowChats(root, locks, (id) => id)).resolves.toEqual(new Set())
    await expect(hqReadDoneRowChats(root, locks, (id) => id, true)).rejects.toThrow()
  })

  it('reads the plans from <hq>/runs and never a path outside it', async () => {
    root = await mkdtemp(join(tmpdir(), 'hq-done-rows-'))
    await mkdir(join(root, 'runs'))
    await writeFile(join(root, 'runs', '2026-11-29-x.md'), PLAN)
    const done = await hqReadDoneRowChats(
      root,
      [
        { plan: '2026-11-29-x', row: 'T1', sessionId: 'a' },
        { plan: '../2026-11-29-x', row: 'T1', sessionId: 'b' }
      ],
      (id) => id
    )
    expect([...done]).toEqual(['a'])
  })
})

describe('hqDoneRowChatsOf (Codex 09.12: one snapshot with the Lead lines)', () => {
  const lock = (plan: string, row: string, sessionId: string) => ({ plan, row, sessionId })
  const name = '2026-12-01-lead-x'

  it('frees a DONE row’s chat from texts already read', () => {
    const texts = new Map([[`${name}.md`, PLAN]])
    expect([...hqDoneRowChatsOf([lock(name, 'T1', 'a')], texts, (id) => id)]).toEqual(['a'])
    expect([...hqDoneRowChatsOf([lock(name, 'T2', 'b')], texts, (id) => id)]).toEqual([])
  })

  it('holds back only the chat whose locked plan is missing, not every target (stale lock)', () => {
    const texts = new Map([[`${name}.md`, PLAN]])
    const stale = lock('2026-11-01-gone', 'T1', 'old')
    const done = hqDoneRowChatsOf([stale, lock(name, 'T2', 'b')], texts, (id) => id)
    expect([...done]).toEqual(['old'])
  })
})
