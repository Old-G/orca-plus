// Custom build (rollback-copies): only copies older than the newest profile copy go, nothing else in home.
// Run: node --test scripts/orca-plus-rollback-copies.test.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pruneRollbackCopies } from './orca-plus-rollback-copies.mjs'

const HOUR = 3600 * 1000
const now = Date.now()

function profileAt(dir) {
  mkdirSync(join(dir, 'agent-sessions'), { recursive: true })
  writeFileSync(join(dir, 'Local State'), '{}')
}
function age(dir, hours) {
  const t = new Date(now - hours * HOUR)
  utimesSync(dir, t, t)
}

test('keeps exactly the newest settled profile copy and everything that is not a copy', () => {
  const home = mkdtempSync(join(tmpdir(), 'rollback-copies-'))
  try {
    const ship = join(home, 'orca-plus-backup-20261220-232547')
    profileAt(join(ship, 'profile'))
    const older = join(home, '.orca-rollback-20261220.ab12')
    profileAt(join(older, 'previous', 'profile'))
    const newest = join(home, '.orca-router-24a9d5b-rollback.qec1uz2f')
    profileAt(join(newest, 'before-router', 'backup-232547', 'profile'))
    const scratch = join(home, '.orca-rollback-20261221.cd34')
    mkdirSync(scratch)
    const inProgress = join(home, 'orca-plus-backup-20261221-090000')
    profileAt(join(inProgress, 'profile'))
    const outside = join(home, 'outside')
    profileAt(outside)
    age(outside, 20)
    symlinkSync(outside, join(home, '.orca-old-rollback-link'))
    writeFileSync(join(home, 'orca-plus-backup-orca-data-20261001-subs.json'), '{}')
    mkdirSync(join(home, '.orca-relay'))
    age(older, 10)
    age(ship, 5)
    age(newest, 3)
    age(scratch, 1)

    const r = pruneRollbackCopies({ home, apply: true, now })
    assert.deepEqual(r.removed.sort(), [older, ship].sort())
    for (const kept of [newest, scratch, inProgress, outside, join(home, '.orca-relay')]) {
      assert.ok(existsSync(kept), kept)
    }
    assert.ok(existsSync(join(home, 'orca-plus-backup-orca-data-20261001-subs.json')))
    assert.ok(existsSync(join(home, '.orca-old-rollback-link')))

    const again = pruneRollbackCopies({ home, apply: true, now })
    assert.deepEqual(again.removed, [])
    assert.equal(again.anchor.path, newest)

    const shipEnd = pruneRollbackCopies({ home, apply: true, now, keep: inProgress, inShip: true })
    assert.deepEqual(shipEnd.removed.sort(), [newest, scratch].sort())
    assert.ok(existsSync(inProgress))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('removes nothing when no copy holds a settled profile', () => {
  const home = mkdtempSync(join(tmpdir(), 'rollback-copies-'))
  try {
    const empty = join(home, '.orca-rollback-x')
    mkdirSync(empty)
    age(empty, 10)
    profileAt(join(home, 'orca-plus-backup-20261221-100000', 'profile'))
    const r = pruneRollbackCopies({ home, apply: true, now })
    assert.equal(r.anchor, null)
    assert.deepEqual(r.removed, [])
    assert.ok(existsSync(empty))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
