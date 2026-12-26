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

const HEAD = '| # | Task | Project | Chat | Status |\n|---|---|---|---|---|'

describe('every table of the plan file (SW1)', () => {
  const freed = (text: string, ...rows: string[]) => [
    ...hqDoneRowChats(
      rows.map((row) => ({ plan: 'p', row, sessionId: row })),
      () => text,
      (id) => id
    )
  ]
  const first = `${HEAD}\n| T1 | a | web | — | DONE |\n| T2 | b | web | — | going |`

  it('frees a DONE row of a later table and of rows below a blank line, by their own columns', () => {
    const text = `${first}\n\n| T3 | c | web | — | DONE |\n| T4 | d | web | — | going |\n\n## Next\n
| # | Status | Worker chat |\n|---|---|---|\n| S1 | DONE | — |\n| S2 | going | DONE |`
    expect(freed(text, 'T1', 'T2', 'T3', 'T4', 'S1', 'S2')).toEqual(['T1', 'T3', 'S1'])
  })

  it('holds a chat while a row with the same id is open in any table, in either order', () => {
    const table = (status: string) => `${HEAD}\n| T1 | a | web | — | ${status} |`
    expect(freed(`${table('DONE')}\n\n${table('going')}`, 'T1')).toEqual([])
    expect(freed(`${table('going')}\n\n${table('DONE')}`, 'T1')).toEqual([])
    expect(freed(`${table('DONE')}\n\n${table('DONE')}`, 'T1')).toEqual(['T1'])
  })

  it('holds a chat while its row is open under a longer id or in a table with no chat or status column', () => {
    const done = `${HEAD}\n| T1 | a | web | — | DONE |\n| T2 | b | web | — | DONE |`
    const noted = `${HEAD}\n| T1 (DEV-1) | a | web | — | going |\n| T2-b | c | web | — | going |`
    expect(freed(`${noted}\n\n${done}`, 'T1', 'T2')).toEqual(['T2'])
    const bare = '| # | Task | Status |\n|---|---|---|\n| T1 | a | going |'
    expect(freed(`${done}\n\n${bare}`, 'T1', 'T2')).toEqual(['T2'])
    const unsaid = '| # | Task | Chat |\n|---|---|---|\n| T1 (DEV-1) | a | — |'
    expect(freed(`${unsaid}\n\n${done}`, 'T1', 'T2')).toEqual(['T2'])
  })

  it('never takes «1», «retro», a range or a table that is not the plan’s for a task row', () => {
    const text = [
      first,
      '',
      '| 1 | old number | web | — | DONE |',
      '| retro | look back | web | — | DONE |',
      '| T5–T7 | moved | web | — | DONE |',
      '',
      '| # | Risk | Status |\n|---|---|---|\n| R1 | no chat column | DONE |',
      '',
      '| R2 | below the risks | web | — | DONE |',
      '',
      '| # | Chat | Note |\n|---|---|---|\n| R3 | — | DONE |',
      '',
      '| Name | Chat | Status |\n|---|---|---|\n| R4 | — | DONE |',
      '',
      '| R5 | below the names | web | — | DONE |'
    ].join('\n')
    const ids = ['1', 'retro', 'T5', 'T6', 'T5–T7', 'R1', 'R2', 'R3', 'R4', 'R5']
    expect(freed(text, 'T1', ...ids)).toEqual(['T1'])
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

  it('does not free a chat by a row that moved to the plan’s archives (SW1)', async () => {
    root = await mkdtemp(join(tmpdir(), 'hq-done-rows-'))
    const name = '2026-11-29-x'
    await mkdir(join(root, 'runs', name), { recursive: true })
    await writeFile(join(root, 'runs', `${name}.md`), PLAN)
    for (const archive of ['decisions.md', 'itogi.md']) {
      await writeFile(join(root, 'runs', name, archive), `${HEAD}\n| T8 | a | web | — | DONE |`)
    }
    const lock = (row: string) => ({ plan: name, row, sessionId: row })
    const done = await hqReadDoneRowChats(root, [lock('T1'), lock('T8')], (id) => id)
    expect([...done]).toEqual(['T1'])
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
