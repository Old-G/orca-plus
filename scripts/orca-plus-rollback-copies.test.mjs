// Custom build (rollback-copies): only profile copies older than the newest complete one go, nothing else in home.
// Run: node --test scripts/orca-plus-rollback-copies.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { COMPLETE_MARK, pruneRollbackCopies } from './orca-plus-rollback-copies.mjs'

const HOUR = 3600 * 1000
const now = Date.now()

function profileAt(dir, layout = 'agent-sessions') {
  mkdirSync(dir, { recursive: true })
  if (layout === 'agent-sessions') {
    mkdirSync(join(dir, 'agent-sessions'))
  } else {
    writeFileSync(join(dir, 'agent-session-domain.db'), '')
  }
  writeFileSync(join(dir, 'Local State'), '{}')
}
function complete(copy) {
  writeFileSync(join(copy, COMPLETE_MARK), 'x')
}
function age(dir, hours) {
  const t = new Date(now - hours * HOUR)
  utimesSync(dir, t, t)
}
function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), 'rollback-copies-'))
  try {
    return fn(home)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

test('keeps the newest complete copy; removes only older profile copies', () =>
  withHome((home) => {
    const oldShip = join(home, 'orca-plus-backup-20261219-232547')
    profileAt(join(oldShip, 'profile'), 'db')
    const older = join(home, '.orca-rollback-20261220.ab12')
    profileAt(join(older, 'previous', 'profile'))
    const notes = join(home, '.orca-notes-rollback.zz')
    mkdirSync(notes)
    writeFileSync(join(notes, 'fix.patch'), 'diff')
    const ship = join(home, 'orca-plus-backup-20261220-232547')
    profileAt(join(ship, 'profile'))
    complete(ship)
    const interrupted = join(home, '.orca-router-24a9d5b-rollback.qec1uz2f')
    profileAt(join(interrupted, 'before-router', 'backup-232547', 'profile'))
    const outside = join(home, 'outside')
    profileAt(outside)
    symlinkSync(outside, join(home, '.orca-old-rollback-link'))
    writeFileSync(join(home, 'orca-plus-backup-orca-data-20261001-subs.json'), '{}')
    age(oldShip, 30)
    age(older, 20)
    age(notes, 15)
    age(ship, 10)
    age(interrupted, 3)

    const r = pruneRollbackCopies({ home, apply: true, inShip: true })
    assert.deepEqual(r.removed.sort(), [older, oldShip].sort())
    for (const kept of [ship, interrupted, notes, outside, join(home, '.orca-old-rollback-link')]) {
      assert.ok(existsSync(kept), kept)
    }

    const shipEnd = join(home, 'orca-plus-backup-20261221-090000')
    profileAt(join(shipEnd, 'profile'))
    complete(shipEnd)
    const end = pruneRollbackCopies({
      home: relative(process.cwd(), home),
      apply: true,
      inShip: true,
      keep: shipEnd
    })
    assert.deepEqual(end.removed.sort(), [ship, interrupted].sort())
    assert.ok(existsSync(shipEnd) && existsSync(notes))
  }))

test('an unfinished copy never lets older ones go', () =>
  withHome((home) => {
    const usable = join(home, '.orca-router-24a9d5b-rollback.qec1uz2f')
    profileAt(join(usable, 'profile'))
    age(usable, 10)
    profileAt(join(home, 'orca-plus-backup-20261221-100000', 'profile'))
    const r = pruneRollbackCopies({ home, apply: true, inShip: true })
    assert.equal(r.anchor, null)
    assert.deepEqual(r.removed, [])
    assert.throws(
      () =>
        pruneRollbackCopies({
          home,
          apply: true,
          inShip: true,
          keep: join(home, 'orca-plus-backup-20261221-100000')
        }),
      /not a finished backup/
    )
    assert.throws(
      () => pruneRollbackCopies({ home, keep: join(home, 'nope') }),
      /not a rollback copy/
    )
    assert.ok(existsSync(usable))
  }))

test(
  'apply outside a ship takes the ship lock and backs off while a ship holds it',
  { skip: process.platform !== 'darwin' },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'rollback-copies-'))
    try {
      const old = join(home, '.orca-rollback-old')
      profileAt(join(old, 'profile'))
      age(old, 5)
      const ship = join(home, 'orca-plus-backup-20261221-100000')
      profileAt(join(ship, 'profile'))
      complete(ship)
      const lock = join(home, '.orca-plus-ship.lock')
      writeFileSync(lock, '')
      const holder = spawn('/usr/bin/lockf', ['-k', lock, '/bin/sleep', '1'])
      await new Promise((r) => setTimeout(r, 300))
      assert.equal(pruneRollbackCopies({ home, apply: true }).skipped, 'a ship is running')
      assert.ok(existsSync(old))
      await new Promise((r) => holder.on('exit', r))
      const r = pruneRollbackCopies({ home, apply: true })
      assert.deepEqual(r.removed, [old])
      assert.ok(existsSync(lock), 'the lock file keeps its inode')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
)
