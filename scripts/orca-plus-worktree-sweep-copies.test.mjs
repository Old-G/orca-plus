// Custom build (worktree-sweep): how long saved work is kept, and the copy check under launchd's locale.
// Run: node --test scripts/orca-plus-worktree-sweep-copies.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { isBackupExpired, isCopyExpired } from './orca-plus-worktree-sweep-rules.mjs'

test('saved uncommitted work and its secrets copy are kept 90 days, everything else 30 (owner 01.01)', () => {
  const at = (days) => Date.UTC(2026, 9, 1) + days * 86_400_000
  const sha = 'a'.repeat(12)
  for (const ref of [`feat-${sha}-uncommitted`, `feat-${sha}-uncommitted-1791000000000-42`]) {
    const full = `refs/orca-plus-sweep/20261001/${ref}`
    assert.equal(isBackupExpired(full, at(89)), false, ref)
    assert.equal(isBackupExpired(full, at(91)), true, ref)
  }
  // A branch merely named so is an ordinary backup.
  assert.equal(isBackupExpired(`refs/orca-plus-sweep/20261001/x-uncommitted-${sha}`, at(31)), true)
  const copy = 'acme--wt-aaaaaaaaaaaa-0123abcd'
  assert.equal(isCopyExpired('20261001', `${copy}.tar.gz`, at(31)), true)
  assert.equal(isCopyExpired('20261001', `${copy}-uncommitted.tar.gz`, at(89)), false)
  assert.equal(
    isCopyExpired('20261001', `${copy}-uncommitted-1791000000000-42.tar.gz`, at(89)),
    false
  )
  assert.equal(isCopyExpired('20261001', `${copy}-uncommitted.tar.gz`, at(91)), true)
})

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
