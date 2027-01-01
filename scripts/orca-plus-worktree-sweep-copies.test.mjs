// Custom build (worktree-sweep): the copy of ignored files checked under launchd's locale.
// Run: node --test scripts/orca-plus-worktree-sweep-copies.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('the copy check passes for non-ASCII names in the launchd job environment (no LANG, no LC_ALL)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sweep-locale-'))
  const paths = ['папка', 'папка/дом с нуля.md', 'back\\slash.txt']
  mkdirSync(join(dir, 'wt', 'папка'), { recursive: true })
  writeFileSync(join(dir, 'wt', paths[1]), 'x')
  writeFileSync(join(dir, 'wt', paths[2]), 'y')
  const files = join(import.meta.dirname, 'orca-plus-worktree-sweep-files.mjs')
  const code = `
    const { archiveManifest } = await import(${JSON.stringify(files)})
    const args = ${JSON.stringify({ repo: 'acme', wtPath: join(dir, 'wt'), head: 'a'.repeat(40), paths, now: 0, attic: join(dir, 'attic') })}
    console.log(JSON.stringify(archiveManifest(args)))`
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    env: { PATH: process.env.PATH, HOME: dir },
    encoding: 'utf8'
  })
  const result = JSON.parse(res.stdout)
  assert.equal(result.ok, true, result.err)
  rmSync(dir, { recursive: true, force: true })
})
