#!/usr/bin/env node
// Custom build (rollback-copies): one Orca+ profile copy for rollback per machine (owner 21.12). On 20.12
// five ~13 GB copies left 13 GB free: ship chats made their own in mktemp folders and nobody removed them.
//
//   node scripts/orca-plus-rollback-copies.mjs            dry run: which copies would go and why the rest stay
//   node scripts/orca-plus-rollback-copies.mjs --apply    remove every copy older than the newest one
//   options: --keep <dir> (keep this copy instead of the newest: the backup a verified ship just made)
//            --in-ship (orca-plus-ship.sh calls it while holding the ship lock) · --json · --home <dir>
//            --settle-minutes <n> (default 30)
//
// A copy is a folder in home named orca-plus-backup-<YYYYMMDD>-<HHMMSS> (orca-plus-ship.sh) or .orca-*rollback*
// (made by hand). The newest one is the newest copy that holds a profile (`Local State` and `agent-sessions`
// within three levels) and was made at least --settle-minutes ago, so a copy still being written does not count.
// Every copy made before it goes; copies made after it stay. No profile copy at all → nothing goes. While a ship
// holds ~/.orca-plus-ship.lock nothing goes unless --in-ship. Symlinks are never followed or removed.
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const SHIP_COPY = /^orca-plus-backup-\d{8}-\d{6}$/
const HAND_COPY = /^\.orca-.*rollback/
const PROFILE_MARKERS = ['Local State', 'agent-sessions']
const PROFILE_DEPTH = 3
export const SETTLE_MS = 30 * 60 * 1000

function entries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

export function holdsProfile(dir, depth = PROFILE_DEPTH) {
  const list = entries(dir)
  const names = new Set(list.map((e) => e.name))
  if (PROFILE_MARKERS.every((m) => names.has(m))) {
    return true
  }
  if (depth === 0) {
    return false
  }
  // Why skip .app: an app bundle holds thousands of files and never a profile.
  return list.some(
    (e) => e.isDirectory() && !e.name.endsWith('.app') && holdsProfile(join(dir, e.name), depth - 1)
  )
}

// Why the min: a folder's mtime moves forward with every write, its birth time does not; Linux may have none.
function bornMs(path) {
  const st = lstatSync(path)
  return Math.min(st.birthtimeMs > 0 ? st.birthtimeMs : Infinity, st.mtimeMs)
}

export function listCopies(home) {
  return entries(home)
    .filter((e) => e.isDirectory() && (SHIP_COPY.test(e.name) || HAND_COPY.test(e.name)))
    .map((e) => {
      const path = join(home, e.name)
      return { path, born: bornMs(path), profile: holdsProfile(path) }
    })
    .sort((a, b) => a.born - b.born)
}

export function planPrune({ home, now = Date.now(), keep = null, settleMs = SETTLE_MS }) {
  const copies = listCopies(home)
  const anchor = keep
    ? copies.find((c) => c.path === resolve(keep))
    : copies.filter((c) => c.profile && now - c.born >= settleMs).at(-1)
  if (!anchor) {
    return { copies, anchor: null, remove: [] }
  }
  return { copies, anchor, remove: copies.filter((c) => c !== anchor && c.born < anchor.born) }
}

// Why -k and -n: plain lockf unlinks the lock file afterwards, and the ship relies on its inode staying put.
export function shipRunning(home) {
  const lock = join(home, '.orca-plus-ship.lock')
  if (!existsSync(lock)) {
    return false
  }
  const r = spawnSync('/usr/bin/lockf', ['-k', '-n', '-s', '-t', '0', lock, '/usr/bin/true'])
  return r.status === 75
}

export function pruneRollbackCopies({
  home = homedir(),
  apply = false,
  keep = null,
  inShip = false,
  now = Date.now(),
  settleMs = SETTLE_MS,
  log = () => {}
} = {}) {
  if (!inShip && shipRunning(home)) {
    return { skipped: 'a ship is running', copies: [], anchor: null, remove: [], removed: [], failed: [] }
  }
  const plan = planPrune({ home, now, keep, settleMs })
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
        log({ event: 'rollback-copy-removed', path: copy.path, keptNewest: plan.anchor.path })
      } catch (error) {
        failed.push({ path: copy.path, err: error.message })
        log({ event: 'rollback-copy-failed', path: copy.path, err: error.message })
      }
    }
  }
  return { skipped: null, ...plan, removed, failed }
}

export function describe(result, apply) {
  if (result.skipped) {
    return [`Rollback copies: left alone — ${result.skipped}`]
  }
  const local = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000)
  const at = (c) => local(c.born).toISOString().slice(0, 16).replace('T', ' ')
  const lines = [
    `Rollback copies: ${result.copies.length}, ${apply ? 'removed' : 'would remove'} ${apply ? result.removed.length : result.remove.length}`
  ]
  for (const c of result.copies) {
    const verdict =
      c === result.anchor
        ? 'keep (the newest)'
        : result.remove.includes(c)
          ? apply
            ? result.removed.includes(c.path)
              ? 'removed'
              : `FAILED: ${result.failed.find((f) => f.path === c.path)?.err}`
            : 'would remove'
          : result.anchor
            ? 'keep (made after the newest)'
            : 'keep (no settled profile copy yet)'
    lines.push(`  ${verdict.padEnd(34)} ${at(c)}  ${c.profile ? 'profile' : 'no profile'}  ${c.path}`)
  }
  return lines
}

function parseArgs(argv) {
  const opts = { apply: false, keep: null, inShip: false, json: false, home: homedir(), settleMs: SETTLE_MS }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') opts.apply = true
    else if (a === '--in-ship') opts.inShip = true
    else if (a === '--json') opts.json = true
    else if (a === '--keep') opts.keep = argv[++i]
    else if (a === '--home') opts.home = argv[++i]
    else if (a === '--settle-minutes') opts.settleMs = Number(argv[++i]) * 60 * 1000
    else throw new Error(`unknown option ${a}`)
  }
  if (!Number.isFinite(opts.settleMs) || opts.settleMs < 0) {
    throw new Error('--settle-minutes must be a number ≥ 0')
  }
  return opts
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    const result = pruneRollbackCopies(opts)
    if (opts.json) {
      console.log(JSON.stringify(result, null, 1))
    } else {
      console.log(describe(result, opts.apply).join('\n'))
    }
    process.exit(result.failed.length ? 1 : 0)
  } catch (error) {
    console.error(`rollback-copies: ${error.message}`)
    process.exit(2)
  }
}
