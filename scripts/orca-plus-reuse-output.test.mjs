import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { reuseOrBuild } from './orca-plus-reuse-output.mjs'

let base
let sources

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'orca-reuse-'))
  mkdirSync(join(base, 'out'))
  writeFileSync(join(base, 'read.ts'), 'one')
  sources = 'commit-1'
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const step = () =>
  reuseOrBuild({
    base,
    stamp: join(base, 'cache', 'step.json'),
    sources: () => sources,
    outputs: ['out'],
    build() {
      writeFileSync(join(base, 'out', 'page.js'), 'page')
      return ['read.ts']
    }
  })

it('an output is kept only while its sources, its inputs and its own bytes are unchanged', async () => {
  expect(await step()).toBe('built')
  expect(await step()).toBe('reused')
  sources = 'commit-2'
  expect(await step()).toBe('built')
  writeFileSync(join(base, 'read.ts'), 'two')
  expect(await step()).toBe('built')
  writeFileSync(join(base, 'out', 'page.js'), 'from another commit')
  expect(await step()).toBe('built')
  writeFileSync(join(base, 'out', 'left-over.js'), '')
  expect(await step()).toBe('built')
  rmSync(join(base, 'read.ts'))
  expect(await step()).toBe('built')
})

it('a build that failed is not taken for a finished one', async () => {
  await step()
  sources = 'commit-2'
  const failing = reuseOrBuild({
    base,
    stamp: join(base, 'cache', 'step.json'),
    sources: () => sources,
    outputs: ['out'],
    build() {
      throw new Error('no build')
    }
  })
  await expect(failing).rejects.toThrow('no build')
  sources = 'commit-1'
  expect(await step()).toBe('built')
})
