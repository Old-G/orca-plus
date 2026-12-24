import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readOgeHints } from './oge-hints'

const NOW = 1_800_000_000_000
const EXACT = { trust: 'exact', chat: 'c1', name: 'store/labels' }
let dir: string
let file: string
const save = (value: unknown): Promise<void> => writeFile(file, JSON.stringify(value))

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oge-hints-'))
  file = join(dir, 'hints.json')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

it('gives what OGE wrote, and only entries it understands', async () => {
  const sort = { trust: 'sort', chat: null, name: null }
  const guess = { trust: 'hint', chat: 'c2', name: null }
  const closed = { ...EXACT, work: 'Labels' }
  await save({
    v: 1,
    at: NOW - 12_000,
    hints: {
      a: EXACT,
      b: guess,
      c: sort,
      d: { ...EXACT, chat: null },
      e: { trust: 'sure' },
      f: 1,
      g: closed,
      h: { ...EXACT, work: 1 }
    }
  })
  expect(await readOgeHints(file, NOW)).toEqual({ a: EXACT, b: guess, c: sort, g: closed })
})

it('gives nothing when OGE is off, stopped, half-way through or of another shape', async () => {
  expect(await readOgeHints(file, NOW)).toEqual({})
  expect(await readOgeHints(dir, NOW)).toEqual({})
  await writeFile(file, '{"v":1,"at":18')
  expect(await readOgeHints(file, NOW)).toEqual({})
  for (const change of [{ v: 2 }, { at: NOW - 121_000 }, { at: null }, { hints: [EXACT] }]) {
    await save({ v: 1, at: NOW, hints: { a: EXACT }, ...change })
    expect(await readOgeHints(file, NOW)).toEqual({})
  }
  await save({ v: 1, at: NOW, hints: { a: { ...EXACT, name: 'x'.repeat(300_000) } } })
  expect(await readOgeHints(file, NOW)).toEqual({})
})
