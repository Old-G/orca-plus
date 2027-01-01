// Custom build (rollback-copies): only ship copies older than the newest usable one go; hand-made folders never.
// Run: node --test scripts/orca-plus-rollback-copies.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { COMPLETE_MARK, markComplete, pruneRollbackCopies } from './orca-plus-rollback-copies.mjs'

const now = Date.now()
function profileAt(dir) {
  mkdirSync(join(dir, 'agent-sessions'), { recursive: true })
  writeFileSync(join(dir, 'Local State'), '{}')
}
function shipCopy(home, stamp, { oldApp = true, done = true } = {}) {
  const dir = join(home, `orca-plus-backup-${stamp}`)
  mkdirSync(join(dir, 'profile'), { recursive: true })
  writeFileSync(join(dir, 'profile', 'agent-session-domain.db'), '')
  writeFileSync(join(dir, 'profile', 'Local State'), '{}')
  writeFileSync(join(dir, 'state.sha'), '')
  if (oldApp) {
    mkdirSync(join(dir, 'Orca Plus.app.old', 'Contents', 'MacOS'), { recursive: true })
    writeFileSync(join(dir, 'Orca Plus.app.old', 'Contents', 'Info.plist'), '')
    writeFileSync(join(dir, 'Orca Plus.app.old', 'Contents', 'MacOS', 'Orca Plus'), '', {
      mode: 0o755
    })
  }
  if (done) {
    writeFileSync(join(dir, COMPLETE_MARK), 'x')
  }
  return dir
}
function age(dir, hours) {
  const t = new Date(now - hours * 3600_000)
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

test('removes only older ship copies; hand-made folders and odd ship copies stay', () =>
  withHome((home) => {
    const oldShip = shipCopy(home, '20261218-100000', { oldApp: false, done: false })
    const oddShip = shipCopy(home, '20261219-100000')
    writeFileSync(join(oddShip, 'notes.txt'), 'mine')
    const handPure = join(home, '.orca-rollback-20261220.ab12')
    profileAt(handPure)
    const handMixed = join(home, '.orca-router-24a9d5b-rollback.qec1uz2f')
    profileAt(handMixed)
    writeFileSync(join(handMixed, 'router.patch'), 'diff')
    const ship = shipCopy(home, '20261220-232547')
    const unfinished = shipCopy(home, '20261221-090000', { done: false })
    const outside = join(home, 'outside')
    profileAt(outside)
    symlinkSync(outside, join(home, '.orca-old-rollback-link'))
    age(oldShip, 30)
    age(oddShip, 25)
    age(handPure, 20)
    age(handMixed, 15)
    age(ship, 10)
    age(unfinished, 3)

    const r = pruneRollbackCopies({ home, apply: true, inShip: true })
    assert.equal(r.anchor.path, ship)
    assert.deepEqual(r.removed, [oldShip])
    for (const kept of [
      oddShip,
      handPure,
      handMixed,
      ship,
      unfinished,
      outside,
      join(home, '.orca-old-rollback-link')
    ]) {
      assert.ok(existsSync(kept), kept)
    }
    const shipEnd = shipCopy(home, '20261221-120000')
    const end = pruneRollbackCopies({
      home: relative(process.cwd(), home),
      apply: true,
      inShip: true,
      keep: shipEnd
    })
    assert.deepEqual(end.removed.sort(), [ship, unfinished].sort())
    for (const kept of [oddShip, handPure, handMixed, shipEnd]) {
      assert.ok(existsSync(kept), kept)
    }
  }))

test('an unusable copy never lets older ones go; --mark designates a checked one', () =>
  withHome((home) => {
    const first = shipCopy(home, '20261218-100000', { done: false })
    age(first, 30)
    const noApp = shipCopy(home, '20261219-100000', { oldApp: false })
    age(noApp, 20)
    const fake = shipCopy(home, '20261220-100000')
    rmSync(join(fake, 'profile', 'Local State'))
    symlinkSync(join(home, 'missing'), join(fake, 'profile', 'Local State'))
    age(fake, 10)
    const hand = join(home, '.orca-rollback-x')
    profileAt(hand)
    writeFileSync(join(hand, COMPLETE_MARK), 'x')

    const r = pruneRollbackCopies({ home, apply: true, inShip: true })
    assert.equal(r.anchor, null)
    assert.deepEqual(r.removed, [])
    assert.throws(
      () => pruneRollbackCopies({ home, inShip: true, keep: noApp }),
      /not a usable ship backup/
    )
    assert.throws(
      () => pruneRollbackCopies({ home, keep: join(home, 'nope') }),
      /not a rollback copy/
    )
    assert.throws(() => markComplete({ home, dir: noApp, inShip: true }), /old app/)
    assert.throws(() => markComplete({ home, dir: hand, inShip: true }), /not a ship backup/)

    const target = join(home, 'target.txt')
    writeFileSync(target, 'keep me')
    symlinkSync(target, join(first, COMPLETE_MARK))
    assert.throws(() => markComplete({ home, dir: first, inShip: true }), /EEXIST/)
    assert.equal(readFileSync(target, 'utf8'), 'keep me')
    rmSync(join(first, COMPLETE_MARK))
    markComplete({ home, dir: first, inShip: true })
    assert.equal(pruneRollbackCopies({ home, inShip: true }).anchor.path, first)
  }))

/** A complete ship copy verified `days` ago. */
function verified(home, stamp, days) {
  const dir = shipCopy(home, stamp)
  age(dir, days * 24)
  const t = new Date(now - days * 24 * 3600_000)
  utimesSync(join(dir, COMPLETE_MARK), t, t)
  return dir
}
const planned = (home, extra = {}) =>
  pruneRollbackCopies({ home, ...extra }).remove.map((c) => c.path)

test('the one complete copy goes once it is 3 days old; a ship keeps it (owner 01.01)', () =>
  withHome((home) => {
    const copy = verified(home, '20261220-100000', 2)
    assert.deepEqual(planned(home), [])
    assert.deepEqual(planned(home, { maxAgeDays: 1 }), [copy])
    rmSync(copy, { recursive: true })
    const old = verified(home, '20261218-100000', 4)
    assert.deepEqual(planned(home), [old])
    assert.deepEqual(planned(home, { inShip: true }), [])
    assert.deepEqual(planned(home, { keep: old }), [])
  }))

test('age takes no hand-made folder or odd copy, and a newer unfinished copy changes nothing', () =>
  withHome((home) => {
    const old = verified(home, '20261218-100000', 4)
    const hand = join(home, '.orca-rollback-x')
    profileAt(hand)
    age(hand, 500)
    const odd = shipCopy(home, '20261219-100000')
    writeFileSync(join(odd, 'notes.txt'), 'mine')
    const unfinished = shipCopy(home, '20261221-090000', { done: false })
    age(unfinished, 1)
    assert.deepEqual(planned(home), [old])
  }))

test(
  'the hourly apply removes an aged copy under the ship lock',
  { skip: process.platform !== 'darwin' },
  () =>
    withHome((home) => {
      const old = verified(home, '20261218-100000', 4)
      assert.deepEqual(pruneRollbackCopies({ home, apply: true }).removed, [old])
      assert.equal(existsSync(old), false)
    })
)

test(
  'apply outside a ship takes the ship lock and backs off while a ship holds it',
  { skip: process.platform !== 'darwin' },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'rollback-copies-'))
    const lock = join(home, '.orca-plus-ship.lock')
    writeFileSync(lock, '')
    const holder = spawn('/usr/bin/lockf', ['-k', lock, '/bin/sh', '-c', 'echo held; read _'])
    const exited = new Promise((r) => holder.on('exit', r))
    try {
      const old = shipCopy(home, '20261220-100000', { done: false })
      age(old, 5)
      shipCopy(home, '20261221-100000')
      await new Promise((r) => holder.stdout.once('data', r))
      assert.equal(pruneRollbackCopies({ home, apply: true }).skipped, 'a ship is running')
      assert.ok(existsSync(old))
      holder.stdin.end()
      await exited
      assert.deepEqual(pruneRollbackCopies({ home, apply: true }).removed, [old])
      assert.ok(existsSync(lock), 'the lock file keeps its inode')
    } finally {
      holder.stdin.end()
      await exited
      rmSync(home, { recursive: true, force: true })
    }
  }
)
