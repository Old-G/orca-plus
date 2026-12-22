import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { assertNoUndeclaredNames } from './mobile-web-undeclared-names.mjs'

const dirs = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function sourceDir(source) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-undeclared-names-'))
  dirs.push(dir)
  await writeFile(join(dir, 'screen.tsx'), source)
  return dir
}

test('a name nobody declares stops the build and is named', async () => {
  const dir = await sourceDir(
    "export const SCREENS = [{ get title() { return translate('hq', 'HQ+') } }]\n"
  )
  expect(() => assertNoUndeclaredNames([dir])).toThrow(/screen\.tsx:1: 'translate' is not defined/)
})

test('declared names, page globals and types pass', async () => {
  const dir = await sourceDir(
    'type Label = string\nconst name: Label = window.location.href\nexport const view = <p>{name}</p>\n'
  )
  expect(() => assertNoUndeclaredNames([dir])).not.toThrow()
})

test('a check that read no files does not count as passed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-undeclared-names-'))
  dirs.push(dir)
  expect(() => assertNoUndeclaredNames([dir])).toThrow(/undeclared-name check/)
})
