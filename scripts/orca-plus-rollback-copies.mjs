#!/usr/bin/env node
// Custom build (rollback-copies): one Orca+ profile copy for rollback per machine (owner 21.12). On 20.12
// five ~13 GB copies left 13 GB free: ship chats made their own in mktemp folders and nobody removed them.
//
//   node scripts/orca-plus-rollback-copies.mjs            dry run: which copies would go and why the rest stay
//   node scripts/orca-plus-rollback-copies.mjs --apply    remove the older backups, and the newest once aged
//   node scripts/orca-plus-rollback-copies.mjs --mark <dir>  call an existing backup complete (once, after a look)
//   options: --keep <dir> (keep this complete copy: the backup a verified ship just made)
//            --in-ship (the caller holds ~/.orca-plus-ship.lock) · --max-age-days <n> · --json · --home <dir>
//
// A copy is a folder in home named orca-plus-backup-<YYYYMMDD>-<HHMMSS> (made by orca-plus-ship.sh) or
// .orca-*rollback* (made by hand). Hand-made folders are only listed, never removed (owner 21.12): they may hold
// the only copy of a patch or a note. A ship copy goes only when it holds nothing but the ship's backup layout
// around a real profile (`Local State` file with an `agent-sessions` folder or an `agent-session-domain.db` file),
// and only once a newer ship copy is usable: COMPLETE_MARK (written after a verified ship), that layout and the old
// app (`Orca Plus.app.old`). Copies made after the kept one stay. That newest complete copy goes too once its
// COMPLETE_MARK is --max-age-days old (default 3, owner 01.01), unless a ship calls (--in-ship) or --keep names
// one: a running ship's copy never goes by age. --apply and --mark without --in-ship run under
// the ship lock (macOS lockf), so a ship cannot start mid-prune and a running ship stops the prune. Symlinks are
// never followed or removed.
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const SHIP_COPY = /^orca-plus-backup-\d{8}-\d{6}$/
const HAND_COPY = /^\.orca-.*rollback/
export const COMPLETE_MARK = '.orca-plus-rollback-complete'
const PROFILE_DEPTH = 3
export const MAX_AGE_DAYS = 3
const DAY_MS = 24 * 3600_000
// What orca-plus-ship.sh puts in a backup.
const SHIP_LAYOUT = new Set([
  'profile',
  'Orca Plus.app.old',
  'new',
  'shared',
  'state.sha',
  'repos.count',
  'automations.ids',
  'waits.ids',
  'rsync-errors.log',
  '.DS_Store',
  COMPLETE_MARK
])
const LOCKF = '/usr/bin/lockf'
const LOCK_BUSY = 75

function entries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

function lstatOrNull(path) {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}
const isFile = (path) => Boolean(lstatOrNull(path)?.isFile())
const isDir = (path) => Boolean(lstatOrNull(path)?.isDirectory())
function canAccess(path, mode) {
  try {
    accessSync(path, mode)
    return true
  } catch {
    return false
  }
}
const readableFile = (path) => isFile(path) && canAccess(path, constants.R_OK)
const listableDir = (path) => isDir(path) && canAccess(path, constants.R_OK | constants.X_OK)

// Why lstat: a dangling or redirected symlink is not a profile.
export function isProfileDir(dir) {
  return (
    isFile(join(dir, 'Local State')) &&
    (isDir(join(dir, 'agent-sessions')) || isFile(join(dir, 'agent-session-domain.db')))
  )
}

// Why only for the kept copy: a restore copies it back, so the ship user must be able to read it.
export function isReadableProfile(dir) {
  return (
    readableFile(join(dir, 'Local State')) &&
    (listableDir(join(dir, 'agent-sessions')) || readableFile(join(dir, 'agent-session-domain.db')))
  )
}

export function holdsProfile(dir, depth = PROFILE_DEPTH) {
  if (isProfileDir(dir)) {
    return true
  }
  // Why skip .app: an app bundle holds thousands of files and never a profile.
  return (
    depth > 0 &&
    entries(dir).some(
      (e) =>
        e.isDirectory() && !e.name.endsWith('.app') && holdsProfile(join(dir, e.name), depth - 1)
    )
  )
}

// Nothing but what orca-plus-ship.sh writes, around a real profile.
export function isShipBackup(dir) {
  let list
  try {
    list = readdirSync(dir, { withFileTypes: true })
  } catch {
    // Why: a backup whose contents cannot be listed cannot be checked or restored.
    return false
  }
  return (
    list.every((e) => SHIP_LAYOUT.has(e.name)) &&
    isDir(join(dir, 'profile')) &&
    isProfileDir(join(dir, 'profile'))
  )
}

const hasOldApp = (dir) =>
  isDir(join(dir, 'Orca Plus.app.old')) &&
  isFile(join(dir, 'Orca Plus.app.old', 'Contents', 'Info.plist')) &&
  isFile(join(dir, 'Orca Plus.app.old', 'Contents', 'MacOS', 'Orca Plus')) &&
  canAccess(join(dir, 'Orca Plus.app.old', 'Contents', 'MacOS', 'Orca Plus'), constants.X_OK)

// Why the min: a folder's mtime moves forward with every write, its birth time does not; Linux may have none.
function bornMs(path) {
  const st = lstatSync(path)
  return Math.min(st.birthtimeMs > 0 ? st.birthtimeMs : Infinity, st.mtimeMs)
}

export function listCopies(home) {
  const root = resolve(home)
  const copies = []
  for (const e of entries(root)) {
    if (!e.isDirectory() || !(SHIP_COPY.test(e.name) || HAND_COPY.test(e.name))) {
      continue
    }
    const path = join(root, e.name)
    try {
      copies.push({
        path,
        born: bornMs(path),
        byShip: SHIP_COPY.test(e.name),
        profile: holdsProfile(path),
        removable: SHIP_COPY.test(e.name) && isShipBackup(path),
        oldApp: hasOldApp(path),
        readable: isReadableProfile(join(path, 'profile')),
        complete: isFile(join(path, COMPLETE_MARK)),
        completeAt: lstatOrNull(join(path, COMPLETE_MARK))?.mtimeMs ?? null
      })
    } catch {
      // Why: a copy removed between the listing and the stat is simply gone.
    }
  }
  return copies.sort((a, b) => a.born - b.born)
}

const usable = (c) => c.removable && c.complete && c.oldApp && c.readable

/** `maxAgeDays`: the newest complete copy goes too once verified that long ago; null never by age. */
export function planPrune({ home, keep = null, maxAgeDays = null }) {
  const copies = listCopies(home)
  let anchor
  if (keep) {
    anchor = copies.find((c) => c.path === resolve(keep))
    if (!anchor) {
      throw new Error(`--keep ${keep} is not a rollback copy in ${resolve(home)}`)
    }
    if (!usable(anchor)) {
      throw new Error(
        `--keep ${keep} is not a usable ship backup (needs ${COMPLETE_MARK}, readable profile, old app)`
      )
    }
  } else {
    anchor = copies.findLast(usable)
  }
  if (!anchor) {
    return { copies, anchor: null, remove: [] }
  }
  const aged = maxAgeDays !== null && Date.now() - anchor.completeAt >= maxAgeDays * DAY_MS
  return {
    copies,
    anchor,
    remove: copies.filter((c) => (c === anchor ? aged : c.born < anchor.born && c.removable))
  }
}

/** The copy that stays, or null when even the newest complete one goes by age. */
const keptNewest = ({ anchor, remove }) =>
  anchor && !remove.some((c) => c.path === anchor.path) ? anchor.path : null

function emptyResult(extra) {
  return {
    skipped: null,
    error: null,
    copies: [],
    anchor: null,
    remove: [],
    removed: [],
    failed: [],
    ...extra
  }
}

// Why a child under lockf: Node cannot hold a flock itself; -k keeps the lock file, whose inode the ship needs.
function underShipLock(home, extra) {
  if (process.platform !== 'darwin' || !existsSync(LOCKF)) {
    return emptyResult({ skipped: 'the ship lock needs macOS lockf' })
  }
  const args = [import.meta.filename, '--under-lock', '--json', '--home', resolve(home), ...extra]
  const env = process.versions.electron
    ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    : process.env
  const lock = join(resolve(home), '.orca-plus-ship.lock')
  const r = spawnSync(LOCKF, ['-k', '-t', '0', lock, process.execPath, ...args], {
    encoding: 'utf8',
    env
  })
  if (r.status === LOCK_BUSY) {
    return emptyResult({ skipped: 'a ship is running' })
  }
  if (r.status !== 0 && r.status !== 1) {
    return emptyResult({ error: (r.stderr || r.error?.message || `lockf exit ${r.status}`).trim() })
  }
  try {
    return JSON.parse(r.stdout)
  } catch {
    return emptyResult({ error: 'unreadable answer from the locked prune' })
  }
}

export function pruneRollbackCopies({
  home = homedir(),
  apply = false,
  keep = null,
  inShip = false,
  // Set only by the child underShipLock starts: the lock is held, and it is not a ship calling.
  underLock = false,
  maxAgeDays = MAX_AGE_DAYS,
  log = () => {}
} = {}) {
  if (apply && !inShip && !underLock) {
    const result = underShipLock(home, [
      '--apply',
      '--max-age-days',
      String(maxAgeDays),
      ...(keep ? ['--keep', resolve(keep)] : [])
    ])
    for (const path of result.removed) {
      log({ event: 'rollback-copy-removed', path, keptNewest: keptNewest(result) })
    }
    for (const f of result.failed) {
      log({ event: 'rollback-copy-failed', path: f.path, err: f.err })
    }
    return result
  }
  const plan = planPrune({ home, keep, maxAgeDays: inShip || keep ? null : maxAgeDays })
  const removed = []
  const failed = []
  if (apply) {
    for (const copy of plan.remove) {
      try {
        const st = lstatSync(copy.path)
        if (!st.isDirectory() || bornMs(copy.path) !== copy.born) {
          throw new Error('changed since it was listed')
        }
        rmSync(copy.path, { recursive: true, force: true })
        removed.push(copy.path)
        log({ event: 'rollback-copy-removed', path: copy.path, keptNewest: keptNewest(plan) })
      } catch (error) {
        failed.push({ path: copy.path, err: error.message })
        log({ event: 'rollback-copy-failed', path: copy.path, err: error.message })
      }
    }
  }
  return emptyResult({ ...plan, removed, failed })
}

// Bootstrap: backups made before the mark existed get it once a person checked them (Codex P2 21.12).
export function markComplete({ home = homedir(), dir, inShip = false, underLock = false }) {
  if (!inShip && !underLock) {
    return underShipLock(home, ['--mark', resolve(dir)])
  }
  const copy = listCopies(home).find((c) => c.path === resolve(dir))
  if (!copy || !copy.removable || !copy.oldApp || !copy.readable) {
    throw new Error(
      `--mark ${dir} is not a ship backup with a readable profile and the old app in ${resolve(home)}`
    )
  }
  // Why wx: never follow or overwrite whatever already sits at the mark's path.
  writeFileSync(join(copy.path, COMPLETE_MARK), `${new Date().toISOString()} marked by hand\n`, {
    flag: 'wx'
  })
  return emptyResult({ marked: copy.path })
}

export function describe(result, apply) {
  if (result.error) {
    return [`Rollback copies: FAILED — ${result.error}`]
  }
  if (result.skipped) {
    return [`Rollback copies: left alone — ${result.skipped}`]
  }
  if (result.marked) {
    return [`Rollback copies: marked complete ${result.marked}`]
  }
  const local = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000)
  const at = (c) => local(c.born).toISOString().slice(0, 16).replace('T', ' ')
  const anchorPath = result.anchor?.path
  const staying = keptNewest(result)
  const willGo = new Set(result.remove.map((c) => c.path))
  const lines = [
    `Rollback copies: ${result.copies.length}, ${apply ? 'removed' : 'would remove'} ${apply ? result.removed.length : result.remove.length}`
  ]
  for (const c of result.copies) {
    let verdict
    if (c.path === staying) {
      verdict = 'keep (the newest complete)'
    } else if (willGo.has(c.path)) {
      verdict = !apply
        ? 'would remove'
        : result.removed.includes(c.path)
          ? 'removed'
          : `FAILED: ${result.failed.find((f) => f.path === c.path)?.err}`
    } else if (!c.byShip) {
      verdict = 'keep (made by hand: check it yourself)'
    } else if (!c.removable) {
      verdict = 'keep (unexpected files: check by hand)'
    } else if (anchorPath) {
      verdict = 'keep (made after the newest)'
    } else {
      verdict = 'keep (no usable ship copy yet)'
    }
    const kind = usable(c)
      ? 'complete'
      : c.removable
        ? 'backup'
        : c.profile
          ? 'mixed'
          : 'no profile'
    lines.push(`  ${verdict.padEnd(34)} ${at(c)}  ${kind.padEnd(10)}  ${c.path}`)
  }
  return lines
}

function value(argv, i, name) {
  const v = argv[i]
  if (!v || v.startsWith('--')) {
    throw new Error(`${name} needs a value`)
  }
  return v
}

function parseArgs(argv) {
  const opts = {
    apply: false,
    keep: null,
    mark: null,
    inShip: false,
    underLock: false,
    maxAgeDays: MAX_AGE_DAYS,
    json: false,
    home: homedir()
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') {
      opts.apply = true
    } else if (a === '--in-ship') {
      opts.inShip = true
    } else if (a === '--under-lock') {
      opts.underLock = true
    } else if (a === '--max-age-days') {
      opts.maxAgeDays = Number(value(argv, ++i, a))
    } else if (a === '--json') {
      opts.json = true
    } else if (a === '--keep') {
      opts.keep = value(argv, ++i, a)
    } else if (a === '--mark') {
      opts.mark = value(argv, ++i, a)
    } else if (a === '--home') {
      opts.home = value(argv, ++i, a)
    } else {
      throw new Error(`unknown option ${a}`)
    }
  }
  if (!Number.isFinite(opts.maxAgeDays) || opts.maxAgeDays <= 0) {
    throw new Error('--max-age-days must be > 0')
  }
  return opts
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    const result = opts.mark ? markComplete({ ...opts, dir: opts.mark }) : pruneRollbackCopies(opts)
    if (opts.json) {
      console.log(JSON.stringify(result, null, 1))
    } else {
      console.log(describe(result, opts.apply).join('\n'))
    }
    process.exit(result.error ? 2 : result.failed.length ? 1 : 0)
  } catch (error) {
    console.error(`rollback-copies: ${error.message}`)
    process.exit(2)
  }
}
