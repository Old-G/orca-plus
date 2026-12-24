import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { runPass } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import type { OgeTx } from '../../store/oge-tx'
import { worksPart } from '../works/part'
import { WorksFixture } from '../works/works-fixture'
import { lessonsOfDay } from './lessons'
import { proofPart } from './part'
import { briefOfWork } from './read-works'
import { briefGaps } from './work-brief'
import { workProof } from './work-evidence'

const parts = [worksPart, proofPart]
let dir: string
let live: WorksFixture
let store: OgeStore
let tx: OgeTx
let saved = 0

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-proof-'))
  mkdirSync(join(dir, 'runs', 'one'), { recursive: true })
  live = new WorksFixture(join(dir, 'pulse.db'))
  live.db.exec(
    'ALTER TABLE journal ADD COLUMN title TEXT; ALTER TABLE journal ADD COLUMN needs TEXT; ALTER TABLE journal ADD COLUMN status TEXT'
  )
  live.plan('W1', 'one', null)
  store = new OgeStore(':memory:', parts)
  tx = store.as('test')
})
afterEach(() => {
  live.db.close()
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

function save(name: string, text: string): void {
  const path = join(dir, 'runs', name)
  writeFileSync(path, text)
  // Two saves within one tick of the clock must still differ.
  const at = Date.now() / 1000 + ++saved
  utimesSync(path, at, at)
}
const plan = (...rows: string[]): string =>
  [
    '# One',
    '',
    'Lead chat: chat/lead-one (11111111)',
    '',
    '| # | Task | Status | Budget $ | Check |',
    '|---|---|---|---|---|',
    ...rows
  ].join('\n')

/** One pass a minute later: nothing but the clock tells it to look. */
async function look(): Promise<void> {
  store.db.exec("DELETE FROM oge_state WHERE name = 'proof:looked'")
  const result = await runPass({
    store,
    pulseDb: join(dir, 'pulse.db'),
    runsDir: join(dir, 'runs'),
    parts
  })
  expect(result.errors).toEqual({})
}

test('checked is kept apart from reported', async () => {
  save('one/A2.md', '# A2\nRED A2: no page\nPASS A2\n')
  save('one.md', plan('| A1 | First | DONE, all green | 5 | x |', '| A2 | Second | DONE | 5 | x |'))
  await look()
  const [first, second] = workProof(tx, 'W1').rows
  expect(first).toEqual({ row: 'A1', reported: 'DONE, all green', check: null })
  expect(second).toMatchObject({ reported: 'DONE', check: { passed: true, output: 'PASS A2' } })
  expect(second!.check!.source).toBe(`${join(dir, 'runs', 'one', 'A2.md')}:3`)
  expect(workProof(tx, 'W1').state).toBe('reported')

  // The task file changes with no event of the plan.
  save('one/A1.md', 'PASS A1')
  await look()
  expect(workProof(tx, 'W1').state).toBe('checked')

  // A later failure takes the proof back and leaves the word as it was.
  save('one/A1.md', 'PASS A1\nRED A1: broken')
  await look()
  expect(workProof(tx, 'W1')).toMatchObject({
    state: 'reported',
    rows: [{ reported: 'DONE, all green', check: { passed: false } }, {}]
  })

  // Reopened: the word is gone, the result stays.
  save('one.md', plan('| A1 | First | doing | 5 | x |'))
  await look()
  expect(workProof(tx, 'W1').rows[0]).toMatchObject({ reported: null, check: { passed: false } })
})

test('a new failure in a task file counts while the live base cannot be read', async () => {
  save('one/A1.md', 'PASS A1')
  save('one.md', plan('| A1 | First | DONE | 5 | x |'))
  await look()
  await look()
  expect(workProof(tx, 'W1').state).toBe('checked')
  save('one/A1.md', 'PASS A1\nRED A1')
  store.db.exec("DELETE FROM oge_state WHERE name = 'proof:looked'")
  const absent = join(dir, 'absent.db')
  const result = await runPass({ store, pulseDb: absent, runsDir: join(dir, 'runs'), parts })
  expect(result.errors).toHaveProperty('pulse')
  expect(result.events).toBe(0)
  expect(workProof(tx, 'W1').state).toBe('reported')
})

test('of a plan and a task file that disagree the later one is believed', async () => {
  const passed = (): boolean => workProof(tx, 'W1').rows[0]!.check!.passed
  save('one/A1.md', 'RED A1')
  save('one.md', plan('| A1 | First | DONE, Check PASS | 5 | x |'))
  await look()
  expect(passed()).toBe(true)

  // Saved again for another reason, the old failure is not a new one.
  save('one/A1.md', 'RED A1\nnotes')
  await look()
  expect(passed()).toBe(true)

  save('one/A1.md', 'RED A1\nnotes\nRED A1')
  await look()
  expect(passed()).toBe(false)

  // Neither another row nor a note beside it makes the old PASS newer.
  save(
    'one.md',
    plan('| A1 | First | DONE, Check PASS, merged | 5 | x |', '| A2 | Second | doing | 5 | x |')
  )
  await look()
  expect(passed()).toBe(false)
})

test('a report belongs to the chat that holds the row, and to nobody while that is unknown', async () => {
  const holder = () => tx.get('evidence', 'word:W1:A1')!.chat_id
  live.chat('a')
  live.chat('b')
  live.lock('one', 'A1', 'a')
  save('one.md', plan('| A1 | First | DONE | 5 | x |'))
  const path = join(dir, 'runs', 'one.md')
  utimesSync(path, 1000, 1000)
  await look()
  await look()
  expect(holder()).toBe('a')

  // Another chat takes the row with no edit of the plan.
  live.lock('one', 'A1', 'b', Date.now())
  await look()
  expect(holder()).toBe('b')

  // The same words in a plan saved after the holders were read: the row may have passed on.
  save('one.md', plan('| A1 | First | DONE | 5 | x |'))
  await look()
  await look()
  expect(holder()).toBe(null)
})

test('a look at unchanged files writes nothing', async () => {
  save('one/A1.md', 'PASS A1')
  save('one.md', plan('| A1 | First | DONE | 5 | x |'))
  await look()
  await look()
  const count = () =>
    tx.all("SELECT COUNT(*) AS n FROM event WHERE entity = 'evidence'")[0]!.n as number
  const before = count()
  expect(before).toBe(2)
  await look()
  expect(count()).toBe(before)
})

test('a plan that is put away keeps what it proved', async () => {
  save('one/A1.md', 'PASS A1')
  save('one.md', plan('| A1 | First | DONE | 5 | x |'))
  await look()
  rmSync(join(dir, 'runs', 'one.md'))
  await look()
  expect(workProof(tx, 'W1').state).toBe('checked')
})

test('a work knows its goal, criteria, limit, stops and what it leaves out', async () => {
  save(
    'one.md',
    `${plan('| A1 | First | doing | $5 | `run: bash check.sh A1` |', '| A2 | Second | doing | 2.5 | by eye |')}

Goal: a page that opens
Out of scope: the old page
## Stop
- money
- $20 spent
## Notes
- not a stop
`
  )
  await look()
  const brief = briefOfWork(tx, 'W1')!
  expect(brief).toMatchObject({
    goal: 'a page that opens',
    leavesOut: ['the old page'],
    budget: 7.5,
    stops: ['money', '$20 spent']
  })
  expect(brief.rows.map((row) => row.check)).toEqual(['bash check.sh A1', null])
  expect(briefGaps(brief)).toEqual([])
  expect(briefGaps({ ...brief, stops: [], budget: null })).toEqual(['limit', 'stops'])
})

test('a day tells at most three lessons and none from before the first look', async () => {
  const day = (): string[] =>
    lessonsOfDay(tx, 0, Number.MAX_SAFE_INTEGER).map((lesson) => lesson.text)
  save('one/rakes.md', '- known for a long time\n')
  save('one.md', plan('| A1 | First | doing | 5 | x |'))
  live.plan('W2', 'two', null)
  mkdirSync(join(dir, 'runs', 'two'))
  save('two.md', plan('| B1 | First | doing | 5 | x |'))
  await look()
  expect(day()).toEqual([])
  save(
    'one/rakes.md',
    '- known for a long time\n- lesson a of one\n- lesson b of one\n- lesson c happened again\n'
  )
  // The first lessons a known plan ever writes are news.
  save('two/rakes.md', '- lesson of the other work\n')
  await look()
  expect(day()).toHaveLength(3)
  expect(day()[0]).toBe('lesson c happened again')
  expect(day()).toContain('lesson of the other work')
})
