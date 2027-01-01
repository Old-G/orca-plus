// Custom build (worktree-sweep): what Orca and the system say about a worktree for
// scripts/orca-plus-worktree-sweep.mjs — Orca's worktrees, agents, terminals, tabs and git projects (asked
// through its CLI), and which processes work where (lsof).
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { git, isMainCheckout, real, run } from './orca-plus-worktree-sweep-git.mjs'
import { defaultPulseDb } from './orca-plus-worktree-sweep-pulse.mjs'
import { parseLsofCwd } from './orca-plus-worktree-sweep-rules.mjs'

// Why a named CLI: Orca+ runs this from the app and names its bundled `orca`, so the answer comes from the
// app that asked, not from whatever `orca` a login shell puts first (Codex P1 24.11).
export const ORCA_CLI = process.env.ORCA_PLUS_SWEEP_ORCA || 'orca'

function orcaJson(args) {
  const res = run(ORCA_CLI, [...args, '--json'], { timeout: 60_000, killSignal: 'SIGKILL' })
  if (!res.ok) {
    return null
  }
  try {
    const parsed = JSON.parse(res.out)
    return parsed.ok ? parsed.result : null
  } catch {
    return null
  }
}

const isLocal = (hostId) => !hostId || hostId === 'local'

/**
 * Orca's view of this machine: by real path, each worktree's id, pin, activity, live agents, terminals and
 * open tabs; with `withRepos`, Orca's local git projects. Null when any part is unread or cut short.
 */
export function readOrca(withRepos = true) {
  const list = orcaJson(['worktree', 'list', '--limit', '100000'])
  const ps = orcaJson(['worktree', 'ps', '--limit', '100000'])
  const repoList = withRepos ? orcaJson(['repo', 'list']) : { repos: [] }
  // Why: a cut page hides some worktrees' live agents; a worktree with no row would look idle (Codex P1 10.11).
  if (!list || !ps || !repoList || list.truncated || ps.truncated) {
    return null
  }
  const byPath = new Map()
  const byId = new Map()
  for (const w of list.worktrees) {
    if (!isLocal(w.hostId)) {
      continue
    }
    const path = real(w.path)
    const entry = byPath.get(path) ?? {
      ids: [],
      unread: new Set(),
      pinned: false,
      lastActivityAt: 0,
      liveAgent: false,
      liveTerminal: false,
      isActive: false,
      openTab: false
    }
    entry.ids.push(w.id)
    entry.unread.add(w.id)
    entry.pinned ||= !!w.isPinned
    entry.lastActivityAt = Math.max(entry.lastActivityAt, w.lastActivityAt ?? 0)
    byPath.set(path, entry)
    byId.set(w.id, entry)
  }
  const taskFolders = taskFolderPaths(list.worktrees.filter((w) => isLocal(w.hostId)))
  // Why by id on this host, not by path: an SSH row with the same path would overwrite the local row's
  // liveness (Codex P1 24.11). Two rows of one id or path add up: any live one keeps it.
  for (const row of ps.worktrees) {
    const entry = isLocal(row.hostId) ? byId.get(row.worktreeId) : null
    if (!entry) {
      continue
    }
    entry.liveAgent ||= (row.agents ?? []).some((a) => a.state && a.state !== 'done')
    entry.liveTerminal ||=
      (row.liveTerminalCount ?? 0) > 0 ||
      !!row.hasAttachedPty ||
      (row.unverifiableTerminalCount ?? 0) > 0
    entry.isActive ||= !!row.isActive
    // A chat, browser or live terminal tab left open in it (Codex P2 24.11).
    entry.openTab ||= !!row.hasHostSidebarActivity
    entry.unread.delete(row.worktreeId)
  }
  for (const entry of byPath.values()) {
    entry.id = entry.ids.length === 1 ? entry.ids[0] : null
    entry.psRead = entry.unread.size === 0
  }
  // Why each checked: a folder project inside another repo would bring that repo's worktrees (Codex P1 24.11).
  const repos = repoList.repos
    .filter((r) => (r.kind ?? 'git') === 'git' && !r.connectionId && isLocal(r.executionHostId))
    .map((r) => real(r.path))
    .filter((path) => existsSync(path) && isMainCheckout(path))
  return { byPath, repos: [...new Set(repos)], taskFolders }
}

/** Anchors, member checkouts and roots of the Task Folders that hold more than one checkout. */
function taskFolderPaths(worktrees) {
  const paths = new Set()
  for (const w of worktrees) {
    const others = (w.taskFolderMembers ?? []).filter(
      (m) =>
        m.checkoutPath && m.checkoutPath !== m.sourcePath && real(m.checkoutPath) !== real(w.path)
    )
    if (others.length === 0) {
      continue
    }
    for (const path of [w.path, w.taskFolderRoot, ...others.map((m) => m.checkoutPath)]) {
      if (path) {
        paths.add(real(path))
      }
    }
  }
  return paths
}

export function inTaskFolder(orca, path) {
  return [...orca.taskFolders].some((held) => path === held || path.startsWith(held + sep))
}

/** What Orca says keeps a worktree (see keepReasons); `known` is its entry in readOrca().byPath. */
export function orcaEvidence(known, opts) {
  return {
    pinned: known?.pinned ?? false,
    // Why: a chat close is Orca+'s own word on one worktree; one it does not list was not its chat's.
    orcaUnknown: opts.closedChat && !known,
    orcaTwice: !!known && known.id === null,
    // An Orca worktree with no ps row: its agents are unread, so it is not touched.
    orcaUnread: known ? !known.psRead : false,
    liveAgent: known?.liveAgent ?? false,
    liveTerminal: known?.liveTerminal ?? false,
    // Why: after a chat close the owner still has its workspace selected; Orca+ checked no tab is left.
    onScreen: (!opts.closedChat || !!opts.afterMerge) && (known?.isActive ?? false),
    openTab: (!opts.closedChat || !!opts.afterMerge) && (known?.openTab ?? false)
  }
}

/** What keeps a worktree besides git and processes: Orca, its Task Folders and the chats waiting in it. */
export const appEvidence = (path, known, orca, pulse, opts) => ({
  ...orcaEvidence(known, opts),
  inTaskFolder: inTaskFolder(orca, path),
  pulseUnread: pulse === null,
  pulseHold: pulse?.get(path) ?? null
})

/** Every running process with its working folder; null when lsof cannot tell (then nothing goes). */
export function readProcesses() {
  const res = run('lsof', ['-n', '-P', '-w', '+c', '0', '-d', 'cwd', '-F', 'pcn'], {
    timeout: 60_000
  })
  // lsof exits 1 when it could not read some process; what it did read is still good.
  return /^p\d+/m.test(res.out) ? parseLsofCwd(res.out) : null
}

// Custom build (rollback-copies): a path flag without a value must not turn into a full run that prunes home.
function scopeValue(argv, i, name) {
  const v = argv[i]
  if (!v || v.startsWith('--')) {
    throw new Error(`${name} needs a path`)
  }
  return v
}

export function parseArgs(argv) {
  const opts = {
    apply: false,
    json: false,
    root: null,
    idleHours: 1,
    staleDays: 0,
    pulseDb: defaultPulseDb(),
    repos: [],
    worktrees: [],
    closedChat: false,
    fetch: false,
    reportDir: null,
    maxCopyBytes: 1024 * 1024 ** 2,
    attic: join(homedir(), 'Library', 'Application Support', 'orca-plus', 'worktree-sweep-copies')
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--apply') {
      opts.apply = true
    } else if (arg === '--json') {
      opts.json = true
    } else if (arg === '--root') {
      opts.root = real(scopeValue(argv, ++i, arg))
    } else if (arg === '--idle-hours') {
      opts.idleHours = Number(argv[++i])
    } else if (arg === '--stale-days') {
      opts.staleDays = Number(argv[++i])
    } else if (arg === '--pulse-db') {
      opts.pulseDb = scopeValue(argv, ++i, arg)
    } else if (arg === '--repo') {
      opts.repos.push(real(scopeValue(argv, ++i, arg)))
    } else if (arg === '--worktree') {
      opts.worktrees.push(real(scopeValue(argv, ++i, arg)))
    } else if (arg === '--closed-id') {
      opts.closedId = argv[++i]
      if (!opts.closedId) {
        throw new Error('--closed-id needs the original worktree id')
      }
    } else if (arg === '--after-merge') {
      opts.afterMerge = argv[++i]
      if (!/^[0-9a-f]{64}$/.test(opts.afterMerge)) {
        throw new Error('--after-merge needs a checkout key')
      }
    } else if (arg === '--closed-chat') {
      opts.closedChat = true
    } else if (arg === '--fetch') {
      opts.fetch = true
    } else if (arg === '--report-dir') {
      opts.reportDir = scopeValue(argv, ++i, arg)
    } else if (arg === '--max-copy-mb') {
      opts.maxCopyBytes = Number(argv[++i]) * 1024 ** 2
    } else if (arg === '--attic') {
      opts.attic = scopeValue(argv, ++i, arg)
    } else if (arg === '--log') {
      opts.logFile = scopeValue(argv, ++i, arg)
    } else {
      throw new Error(`unknown option: ${arg}`)
    }
  }
  if (!Number.isFinite(opts.idleHours) || opts.idleHours <= 0) {
    throw new Error('--idle-hours must be > 0')
  }
  if (!Number.isFinite(opts.staleDays) || opts.staleDays < 0) {
    throw new Error('--stale-days must be >= 0')
  }
  if (!Number.isFinite(opts.maxCopyBytes) || opts.maxCopyBytes <= 0) {
    throw new Error('--max-copy-mb must be > 0')
  }
  if (
    (opts.closedId || opts.afterMerge) &&
    (!opts.closedChat || opts.worktrees.length !== 1 || opts.fetch)
  ) {
    throw new Error('a closed workspace check needs one local --worktree and --closed-chat')
  }
  if (opts.closedChat && opts.worktrees.length === 0) {
    throw new Error(
      '--closed-chat needs --worktree: it skips the wait for one worktree, not for all'
    )
  }
  return opts
}

export function checkoutKey(path, mainPath, head, branch, known) {
  if (!known?.id || !head) {
    return null
  }
  try {
    const { dev, ino, birthtimeMs } = statSync(path)
    return createHash('sha256')
      .update(
        JSON.stringify([
          path,
          mainPath,
          head,
          branch,
          known.id,
          known.lastActivityAt,
          dev,
          ino,
          birthtimeMs
        ])
      )
      .digest('hex')
  } catch {
    return null
  }
}
const RETRY_WAITS_S = process.env.ORCA_PLUS_SWEEP_RETRY_S
  ? process.env.ORCA_PLUS_SWEEP_RETRY_S.split(',').map(Number)
  : [30, 60, 120, 240, 300, 300, 300, 300]

/**
 * Orca's view, asked again for a few minutes when it does not answer: after a sleep the nightly job starts
 * before Orca is back. A chat close (Orca+ itself asks) and a dry run read once. The safety stays: still no
 * answer means nothing is removed.
 */
export function readOrcaPatiently(opts) {
  const waits = opts.apply && !opts.closedChat ? RETRY_WAITS_S : []
  let orca = readOrca()
  for (const seconds of waits) {
    if (orca) {
      break
    }
    console.error(`worktree-sweep: Orca is not answering — asking again in ${seconds} s`)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000)
    orca = readOrca()
  }
  return orca
}

/** The night is skipped: a line in the sweep log (best effort) and the reason on stderr. */
export function reportNoOrca(opts, log) {
  try {
    log({ event: 'skipped', trigger: opts.closedChat ? 'chat-close' : 'sweep', reason: 'no Orca' })
  } catch {
    // A log that cannot be written must not hide the reason below.
  }
  // Why: without Orca's view a live chat in a worktree is invisible; better to skip a night than to cut one.
  console.error(
    'worktree-sweep: Orca is not answering or its worktree list is cut short (orca worktree list/ps/repo list) — nothing removed'
  )
}

/**
 * Removes the checkout through Orca (or git for one Orca does not list), never with --force: a refusal
 * (submodules, a file written since the check) keeps the checkout.
 */
export function removeCheckout(row) {
  return row.orcaId
    ? run(ORCA_CLI, ['worktree', 'rm', '--worktree', `id:${row.orcaId}`, '--json'], {
        timeout: 180_000
      })
    : git(row.mainPath, 'worktree', 'remove', row.path)
}
