// Copies the live Orca+ profile for a rollback (scripts/orca-plus-ship.sh).
//
//   node scripts/orca-plus-profile-copy.mjs <profile> <new folder>
//
// APFS clones share their blocks with the original, so the 13 GB take seconds, not minutes. The app keeps
// writing meanwhile: each database is cloned while this process holds its write lock.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  symlinkSync
} from 'node:fs'
import { join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const LOCK_TIMEOUT_MS = 2000
// Chromium's caches and Claude's per-process records rebuild themselves.
const SKIPPED = [
  /^(Cache|Code Cache|GPUCache|DawnGraphiteCache|DawnWebGPUCache)$/,
  /^claude-profiles\/[^/]+\/home\/(sessions|backups)$/
]
// SQLITE_CORRUPT, SQLITE_NOTADB
const DAMAGED = new Set([11, 26])
const DATABASE = /\.(db|sqlite)$/
const DATABASE_SIDE = /\.(db|sqlite)-(wal|shm|journal)$/

const [profile, target] = process.argv.slice(2)
const databases = []

/** A live profile loses files mid-copy; anything else that fails is a failed copy. */
function unlessGone(source, copy) {
  try {
    copy()
  } catch (error) {
    if (lstatSync(source, { throwIfNoEntry: false })) {
      throw error
    }
  }
}

function copyDir(source, destination) {
  mkdirSync(destination, { mode: 0o700 })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    const path = relative(profile, from)
    if (SKIPPED.some((rule) => rule.test(path))) {
      continue
    }
    if (entry.isDirectory()) {
      unlessGone(from, () => copyDir(from, to))
    } else if (entry.isSymbolicLink()) {
      unlessGone(from, () => symlinkSync(readlinkSync(from), to))
    } else if (entry.isFile() && DATABASE.test(entry.name)) {
      databases.push([from, to, path])
    } else if (entry.isFile() && !DATABASE_SIDE.test(entry.name)) {
      unlessGone(from, () => copyFileSync(from, to, constants.COPYFILE_FICLONE))
    }
  }
  const mode = lstatSync(source, { throwIfNoEntry: false })?.mode
  if (mode !== undefined) {
    chmodSync(destination, mode & 0o777)
  }
}

/** In a child process: closing the file in this one would drop the SQLite lock it holds. */
function cloneDatabaseFiles(from, to, sides) {
  for (const side of ['', ...sides]) {
    if (lstatSync(from + side, { throwIfNoEntry: false })) {
      unlessGone(from + side, () => execFileSync('/bin/cp', ['-cp', from + side, to + side]))
    }
  }
}

function copyDatabase([from, to, path]) {
  let live
  try {
    live = new DatabaseSync(from, { timeout: LOCK_TIMEOUT_MS })
    // No commit and no WAL reset under this lock; a checkpoint may run, but its pages are still in the WAL.
    live.exec('BEGIN IMMEDIATE')
  } catch {
    live?.close()
    // Never let SQLite touch this copy: it is not a database, or its -journal must stay for the restore.
    console.log(`WARNING: ${path} — locked or not a database, copied as a plain file`)
    cloneDatabaseFiles(from, to, ['-wal', '-shm', '-journal'])
    return
  }
  try {
    cloneDatabaseFiles(from, to, ['-wal'])
  } finally {
    live.exec('ROLLBACK')
    live.close()
  }
  const copy = new DatabaseSync(to)
  try {
    // Folds the WAL in, and proves the copy opens.
    copy.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    copy.prepare('SELECT count(*) FROM sqlite_master').get()
  } catch (error) {
    if (!DAMAGED.has(error.errcode)) {
      throw error
    }
    // Damaged in the profile already: the copy is as good as the original, and must not stop every ship.
    console.log(`WARNING: ${path} — damaged database, copied as it is`)
  } finally {
    copy.close()
  }
}

copyDir(profile, target)
databases.forEach(copyDatabase)
