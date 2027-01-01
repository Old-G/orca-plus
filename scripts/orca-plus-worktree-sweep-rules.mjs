// Custom build (worktree-sweep): the pure rules of scripts/orca-plus-worktree-sweep.mjs — what keeps a
// worktree, how its branch is kept, what counts as a cache, and the parsers for git and lsof output.
import { createHash } from 'node:crypto'
import { basename, sep } from 'node:path'

export const BACKUP_REF_PREFIX = 'refs/orca-plus-sweep/'
export const BACKUP_KEEP_DAYS = 30
// Why longer: saved uncommitted work may be its only copy, and it costs next to nothing (owner 01.01).
export const SAVED_KEEP_DAYS = 90
const SAVED_REF = /-[0-9a-f]{12}-uncommitted(-\d+-\d+)?$/
const SAVED_COPY = /-[0-9a-f]{8}-uncommitted(-\d+-\d+)?\.tar\.gz$/
export const HOUR_MS = 3_600_000
export const DAY_MS = 24 * HOUR_MS
/** Parses `git worktree list --porcelain`. */
export function parseWorktreePorcelain(text) {
  const entries = []
  let current = null
  for (const line of text.split('\n')) {
    if (line.startsWith('worktree ')) {
      current = {
        path: line.slice(9),
        head: null,
        branch: null,
        detached: false,
        locked: false,
        prunable: false,
        bare: false
      }
      entries.push(current)
    } else if (!current) {
      continue
    } else if (line.startsWith('HEAD ')) {
      current.head = line.slice(5)
    } else if (line.startsWith('branch ')) {
      current.branch = line.slice(7).replace(/^refs\/heads\//, '')
    } else if (line === 'detached') {
      current.detached = true
    } else if (line === 'bare') {
      current.bare = true
    } else if (line === 'locked' || line.startsWith('locked ')) {
      current.locked = true
    } else if (line === 'prunable' || line.startsWith('prunable ')) {
      current.prunable = true
    }
  }
  return entries
}

/**
 * The verdict for one worktree. `ev` is the gathered evidence; returns the reasons it stays (empty =
 * it goes). Pure, so the rules are tested without git.
 */
export function keepReasons(ev) {
  const reasons = []
  if (ev.isMain) {
    reasons.push('main checkout')
  }
  if (ev.bare) {
    reasons.push('bare')
  }
  if (!ev.underRoot) {
    reasons.push(OUTSIDE_ROOT)
  }
  if (ev.hasSubmodules) {
    // Why: Orca's removal may force past git's submodule refusal; a submodule-only commit would go (Codex P1 19.12).
    reasons.push('has submodules')
  }
  if (ev.locked) {
    reasons.push('locked')
  }
  if (ev.pinned) {
    reasons.push('pinned in Orca')
  }
  if (ev.orcaUnknown) {
    reasons.push('Orca does not know it')
  }
  if (ev.orcaTwice) {
    reasons.push('Orca lists it more than once')
  }
  if (ev.orcaUnread) {
    reasons.push('Orca did not report its agents')
  }
  if (ev.liveAgent) {
    reasons.push('an agent is still working')
  }
  if (ev.liveTerminal) {
    reasons.push('a terminal is live')
  }
  if (ev.onScreen) {
    reasons.push('open on screen in Orca')
  }
  if (ev.openTab) {
    reasons.push('a tab is open in it in Orca')
  }
  if (ev.holdsCheckout) {
    reasons.push(`holds another checkout: ${ev.holdsCheckout}`)
  }
  if (ev.liveProcess) {
    reasons.push(`a process works in it: ${ev.liveProcess}`)
  }
  if (ev.processesUnread) {
    reasons.push('running processes unread (lsof)')
  }
  if (ev.idleMs !== null && ev.idleMs < ev.minIdleMs) {
    reasons.push(`active ${Math.round(ev.idleMs / HOUR_MS)} h ago`)
  }
  // Why: the git checks run only once nothing above keeps it, so they speak only after that.
  if (reasons.length > 0) {
    return reasons
  }
  if (ev.dirtyCount === null) {
    reasons.push('git status unreadable')
  } else if (ev.dirtyCount > 0 && !isStale(ev)) {
    reasons.push(`${ev.dirtyCount} uncommitted file(s)`)
  } else if (ev.hiddenCount === null) {
    reasons.push('git index unreadable')
  } else if (ev.hiddenCount > 0) {
    reasons.push(
      `${ev.hiddenCount} tracked file(s) hidden from git status (assume-unchanged, skip-worktree)`
    )
  } else if (!ev.landedIn && !isStale(ev)) {
    reasons.push('has work not in the base branch')
  } else if (ev.unsaved) {
    reasons.push(`uncommitted work cannot be saved: ${ev.unsaved}`)
  } else if (ev.nestedCheckout) {
    reasons.push(`holds another checkout: ${ev.nestedCheckout}`)
  } else if (ev.ignoredUnreadable) {
    reasons.push(`ignored files unreadable: ${ev.ignoredUnreadable}`)
  } else if (ev.copyTooBig) {
    reasons.push(`${ev.copyTooBig} of ignored files beyond caches — too big to keep a copy`)
  }
  return reasons
}

export const OUTSIDE_ROOT = 'outside --root'

/**
 * Nothing moved in it for `staleMs` — Orca, git's HEAD and the changed files themselves (owner 01.01):
 * then unlanded commits and uncommitted files no longer keep it, as both are saved first.
 */
export function isStale({ staleMs, idleMs, changedIdleMs }) {
  return (
    !!staleMs &&
    idleMs !== null &&
    idleMs >= staleMs &&
    (changedIdleMs === undefined || changedIdleMs === null || changedIdleMs >= staleMs)
  )
}

/** Proof for a stale worktree whose commits are nowhere else: they stay on its branch or in the backup ref. */
export function staleProof(idleMs, branch) {
  const kept = branch ? 'branch kept' : 'tip in the backup ref'
  return `idle ${Math.floor(idleMs / DAY_MS)} d, not in base (${kept})`
}

export function isStaleProof(landedIn) {
  return typeof landedIn === 'string' && landedIn.startsWith('idle ')
}

/** A removal on this proof leaves the local branch. */
export function keepsBranch(landedIn) {
  return isPushedOnly(landedIn) || isStaleProof(landedIn)
}

// Why by name: such a file goes to the owner-only copy in the attic, never into git's objects.
const SECRET_NAME =
  /^(\.env(\..+)?|.+\.env|\.envrc|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519).*|.+\.(pem|key|p12|pfx|keystore|jks)|.*(secret|credential|service[-_]?account|token)s?[^/]*\.(json|ya?ml|toml|txt|ini))$/i

export function isSecretName(path) {
  const name = basename(path)
  return SECRET_NAME.test(name) && !/\.(example|sample|template|dist)$/i.test(name)
}

/** An untracked path that is a cache itself or lies in one. */
export function isCachePath(path) {
  return path.split('/').filter(Boolean).some(isRegenerableName)
}

/**
 * Proof for a branch the server holds with nothing unpushed (`upstream`, else null): its work is saved, so
 * once no chat, agent or terminal is left in it the copy goes at once (owner 19.12). Null keeps it.
 */
export function pushedProof(upstream) {
  return upstream ? `${upstream} (pushed)` : null
}

/** A proof that only says the branch is on the server: its local branch stays, as `orca worktree rm` leaves it. */
export function isPushedOnly(landedIn) {
  return typeof landedIn === 'string' && landedIn.endsWith(' (pushed)')
}

/** `YYYYMMDD` of a backup ref, or null. */
export function backupRefDay(ref) {
  const m = new RegExp(`^${BACKUP_REF_PREFIX}(\\d{8})/`).exec(ref)
  return m ? m[1] : null
}

/** `day` (`YYYYMMDD`) is more than `keepDays` before `now`. */
function dayPast(day, keepDays, now) {
  const at = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8)))
  return now - at > keepDays * DAY_MS
}

export function isBackupExpired(ref, now) {
  const day = backupRefDay(ref)
  return !!day && dayPast(day, SAVED_REF.test(ref) ? SAVED_KEEP_DAYS : BACKUP_KEEP_DAYS, now)
}

/** A file in the attic's folder of `day`. */
export function isCopyExpired(day, file, now) {
  return dayPast(day, SAVED_COPY.test(file) ? SAVED_KEEP_DAYS : BACKUP_KEEP_DAYS, now)
}

/**
 * Where a removed worktree's tip is kept. The tip's sha in the name keeps two removals of one branch on
 * the same day apart (Codex P2 10.11). The branch is one path component (`/` → `%2F`, `%` → `%25`), so no
 * backup ref is ever the folder of another — `feat/x` at `aaaa…` next to `feat/x-aaaa…/y` (Codex P2 10.11).
 */
export function backupRefName(day, name, head) {
  const flat = String(name).replaceAll('%', '%25').replaceAll('/', '%2F')
  return `${BACKUP_REF_PREFIX}${day}/${boundedComponent(flat)}-${String(head).slice(0, 12)}`
}

// Why: the flat branch is one file name; git adds `-<sha12>` and `.lock`, and file systems stop at 255
// bytes, so a long nested branch would fail `update-ref` and its worktree would never go (Codex P2 11.11).
const BACKUP_FLAT_MAX_BYTES = 200

/**
 * The flat branch, or its start plus `%h<hash of the whole name>` when it is too long. `%h` never occurs in
 * a flat name (every `%` there is `%25` or `%2F`), so a shortened name cannot equal a short branch's backup.
 * The cut falls on a whole character and never inside a `%XX` escape; the log keeps the full branch name.
 */
function boundedComponent(flat) {
  if (Buffer.byteLength(flat) <= BACKUP_FLAT_MAX_BYTES) {
    return flat
  }
  const tail = `%h${createHash('sha1').update(flat).digest('hex').slice(0, 12)}`
  const budget = BACKUP_FLAT_MAX_BYTES - tail.length
  let kept = ''
  let bytes = 0
  for (const piece of flat.match(/%[0-9A-F]{2}|[^]/gu)) {
    const size = Buffer.byteLength(piece)
    if (bytes + size > budget) {
      break
    }
    kept += piece
    bytes += size
  }
  return `${kept}${tail}`
}

export function dayStamp(now) {
  const d = new Date(now)
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}

// Why: rebuilt by an install or a tool run, so a removal loses nothing by not copying them — wherever they are.
const REGENERABLE_NAMES = new Set([
  'node_modules',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.venv',
  'venv',
  '.next',
  '.nuxt',
  '.turbo',
  '.vite',
  '.parcel-cache',
  '.gradle',
  '.eslintcache',
  '.DS_Store'
])
export const CACHE_SUFFIXES = ['.pyc', '.egg-info', '.tsbuildinfo']
// Why apart: a build's output when git ignores the folder itself (`!! dist/`), but below a folder that is
// copied (`state/build/export.csv`) they can hold someone's results, so there they are copied (Codex P1 24.11).
export const CACHE_NAMES = new Set([
  ...REGENERABLE_NAMES,
  'dist',
  'build',
  'out-tsc',
  'coverage',
  'target',
  '.cache'
])

/** A name skipped wherever it is, below a copied folder too. */
export function isRegenerableName(name) {
  return REGENERABLE_NAMES.has(name) || CACHE_SUFFIXES.some((suffix) => name.endsWith(suffix))
}

/** A name skipped when git lists it as its own ignored entry. */
export function isCacheName(name) {
  return CACHE_NAMES.has(name) || CACHE_SUFFIXES.some((suffix) => name.endsWith(suffix))
}

/**
 * `git status --porcelain -z --ignored`: changed paths, ignored ones that are not caches, and the caches;
 * `loose` are the caches git does not ignore (a `.venv` link under a `.venv/` rule), removed by the sweep.
 */
export function parseStatusZ(text) {
  const dirty = []
  const ignored = []
  const caches = []
  const loose = []
  const parts = text.split('\0')
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i]
    if (entry.length < 4) {
      continue
    }
    const code = entry.slice(0, 2)
    const path = entry.slice(3)
    if (code === '!!') {
      const bucket = isCacheName(basename(path)) ? caches : ignored
      bucket.push(path)
    } else if (code === '??' && isRegenerableName(basename(path))) {
      caches.push(path)
      loose.push(path)
    } else {
      dirty.push(path)
      // A rename or copy carries its old path as the next field.
      if (code[0] === 'R' || code[0] === 'C') {
        i += 1
      }
    }
  }
  return { dirty, ignored, caches, loose }
}

/** `lsof -F pcn -d cwd`: each process with its working folder. */
export function parseLsofCwd(text) {
  const procs = []
  let current = null
  for (const line of text.split('\n')) {
    const value = line.slice(1)
    if (line[0] === 'p') {
      current = { pid: Number(value), cmd: '', cwd: null }
      procs.push(current)
    } else if (current && line[0] === 'c') {
      current.cmd = value
    } else if (current && line[0] === 'n') {
      current.cwd = value
    }
  }
  return procs.filter((proc) => proc.cwd)
}

// Why: Orca polls `git status` in every worktree, and this sweep runs git and lsof there itself.
const PASSING_PROCESSES = new Set(['git', 'lsof'])

/** The first process (not a passing git) whose working folder is the worktree or inside it. */
export function processInside(procs, path, selfPid = process.pid) {
  const hit = procs.find(
    (proc) =>
      proc.pid !== selfPid &&
      !PASSING_PROCESSES.has(proc.cmd) &&
      (proc.cwd === path || proc.cwd.startsWith(path + sep))
  )
  return hit ? `${hit.cmd} (pid ${hit.pid})` : null
}

/**
 * One file name for a worktree's copy of ignored files: `<repo>--<folder>-<sha12>-<path hash>.tar.gz`. The
 * hash of the full path keeps two `qa` checkouts at one tip (in .claude/worktrees and ~/.hc-work) apart.
 */
export function copyFileName(repo, path, head) {
  const safe = (text) => String(text).replace(/[^A-Za-z0-9._-]+/g, '_')
  const where = createHash('sha1').update(String(path)).digest('hex').slice(0, 8)
  return `${safe(repo)}--${safe(basename(path))}-${String(head).slice(0, 12)}-${where}.tar.gz`
}

const TAR_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '\\': 92 }

// Why: in the C locale (a launchd job has no LANG) tar lists a non-ASCII byte as `\320` and `\` as `\\`.
function unquoteTar(line) {
  if (!line.includes('\\')) {
    return line
  }
  const parts = []
  for (const [, octal, escaped, plain] of line.matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/gsu)) {
    if (plain) {
      parts.push(Buffer.from(plain))
    } else {
      const byte = octal ? Number.parseInt(octal, 8) : TAR_ESCAPES[escaped]
      parts.push(byte === undefined ? Buffer.from(`\\${escaped}`) : Buffer.from([byte]))
    }
  }
  return Buffer.concat(parts).toString('utf8')
}

/** Manifest paths a C-locale `tar -t` listing lacks (tar writes a folder as `dir/`). */
export function missingFromListing(paths, listing) {
  const listed = new Set(
    listing
      .split('\n')
      .filter(Boolean)
      .map((line) => unquoteTar(line).replace(/^\.\//, '').replace(/\/+$/, ''))
  )
  return paths.filter((path) => !listed.has(path))
}

/** `git ls-files -v -z`: tracked paths marked assume-unchanged (a lowercase tag) or skip-worktree (`S`). */
export function parseHiddenTracked(text) {
  return text
    .split('\0')
    .filter((entry) => entry.length > 2 && entry[1] === ' ')
    .filter((entry) => entry[0] === 'S' || (entry[0] >= 'a' && entry[0] <= 'z'))
    .map((entry) => entry.slice(2))
}

/** The first other checkout inside `path` (a nested worktree, a clone in an ignored folder), or null. */
export function checkoutInside(checkouts, path) {
  for (const other of checkouts) {
    if (other !== path && other.startsWith(path + sep)) {
      return other.slice(path.length + 1)
    }
  }
  return null
}

export function formatBytes(bytes) {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
}

/** The commit a worktree was created at: the new side of the first line of its HEAD reflog. */
export function firstReflogCommit(text) {
  const m = /^[0-9a-f]{40,64} ([0-9a-f]{40,64}) /.exec(text)
  return m ? m[1] : null
}

/** Time of the newest entry in a reflog's text (`<old> <new> <who> <unix-seconds> <tz>\t<what>`), in ms. */
export function lastReflogAt(text) {
  const lines = text.trimEnd().split('\n')
  const m = /\s(\d{9,})\s[+-]\d{4}\t/.exec(lines.at(-1) ?? '')
  return m ? Number(m[1]) * 1000 : 0
}
