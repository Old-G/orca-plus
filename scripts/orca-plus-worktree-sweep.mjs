#!/usr/bin/env node
// Custom build (worktree-sweep): removes worktrees whose work is finished, so the disk does not fill up
// with one checkout per evening review, automation run, subagent and finished feature.
//
//   node scripts/orca-plus-worktree-sweep.mjs            dry run: what would go and why the rest stays
//   node scripts/orca-plus-worktree-sweep.mjs --apply    remove them
//   options: --idle-hours <n> (default 1, fractions ok) · --json · --report-dir <dir> (<dir>/<ISO week>.md)
//            --repo <main checkout> (repeatable; default: every local repo Orca has)
//            --root <dir> (only worktrees under it; default: every linked worktree of those repos — next to
//              the repo, in <repo>/.claude/worktrees, in ~/orca/workspaces, anywhere git has one)
//            --worktree <path> (repeatable: only these) · --closed-chat (with --worktree: the chat working in it
//              was just closed, so no --idle-hours wait; everything else still holds)
//            --stale-days <n> (default 7, see below)
//            --max-copy-mb <n> (default 1024, see below) · --attic <dir> · --log <file> (where copies and the log go)
//
// A worktree goes only when all of this holds:
//   - it is not the main checkout, is not locked or pinned;
//   - no agent in it is still working, no terminal is live in it, and no process has its folder as cwd;
//   - nothing happened in it for --idle-hours (Orca's activity stamp and git's own index/HEAD files);
//   - no tab is open in it in Orca (nightly; after a chat close Orca+ checks the tabs itself);
//   - it holds no other checkout (a nested worktree or clone would go with it);
//   - `git status` is empty — no edits, no untracked files — and no tracked file is hidden from it
//     (assume-unchanged, skip-worktree);
//   - every change on its branch is already in the project's base branch (see landedIn()), or — with --fetch —
//     its branch on origin holds HEAD (pushedProof(); its local branch stays). Run hourly, so it goes at once.
// One untouched for --stale-days (Orca, HEAD and the changed files' own times) goes without the last two:
// an unlanded branch stays, and uncommitted files are first saved as a commit under
// refs/orca-plus-sweep/<YYYYMMDD>/<branch>-<sha12>-uncommitted (90 days, and so is the attic copy holding secrets; the log and the report say how to
// bring them back), untracked likely secrets (.env and the like) only in the attic copy. Every check above
// still holds, and files that cannot be saved byte for byte, or over --max-copy-mb, keep it.
// Right before the removal all of it is read again — HEAD, branch, status, ignored files, processes and
// Orca's view — and a worktree that moved meanwhile stays; its branch goes only at the tip that was backed up.
// Before a branch is deleted its tip is kept as refs/orca-plus-sweep/<YYYYMMDD>/<branch>-<sha12> for 30 days,
// `/` in the branch written as %2F (a name over 200 bytes is cut and ends in %h<hash>; the log has the
// branch), so `git worktree add <dir> refs/orca-plus-sweep/<date>/feat%2Fx-<sha12>` brings `feat/x` back
// (`git for-each-ref refs/orca-plus-sweep` lists them). Ignored files that are not caches (run state, audit
// logs, outputs, .env) are copied first to <attic>/<YYYYMMDD>/<repo>--<folder>-<sha12>-<hash>.tar.gz, kept 30
// days too (`tar -xzf <copy> -C <dir>` puts them back), and the copy is checked to list every file before
// anything goes; a worktree whose such files pass --max-copy-mb stays. Caches (node_modules, __pycache__,
// .venv, dist…) below an ignored folder are not copied. Remote branches are never touched.
// Folders under ~/orca/workspaces that git does not know as worktrees are listed, never deleted.
// A full run (no --root, --repo or --worktree) also keeps one Orca+ rollback copy in home and removes older ones
// (scripts/orca-plus-rollback-copies.mjs), before Orca is asked anything.
// Repos are Orca's local git projects, each checked to be its own repo's main checkout. ORCA_PLUS_SWEEP_ORCA
// names the orca CLI to ask (Orca+ passes its bundled one).
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import {
  BACKUP_REF_PREFIX,
  DAY_MS,
  HOUR_MS,
  OUTSIDE_ROOT,
  checkoutInside,
  formatBytes,
  isBackupExpired,
  isCopyExpired,
  isStale,
  keepReasons,
  parseWorktreePorcelain,
  processInside,
  staleProof
} from './orca-plus-worktree-sweep-rules.mjs'
import {
  MAX_COPY_FILES,
  hiddenTracked,
  inspectIgnored,
  readStatus
} from './orca-plus-worktree-sweep-files.mjs'
import { readChanges } from './orca-plus-worktree-sweep-snapshot.mjs'
import {
  closesSince,
  isoWeek,
  mergeWeekReport,
  reportDue,
  renderNight
} from './orca-plus-worktree-sweep-report.mjs'
import { removeOne } from './orca-plus-worktree-sweep-remove.mjs'
import {
  parseArgs,
  checkoutKey,
  orcaEvidence,
  readOrcaPatiently,
  reportNoOrca,
  readProcesses
} from './orca-plus-worktree-sweep-orca.mjs'
import {
  fetchOnce,
  git,
  gitTouchedAt,
  isMainCheckout,
  landedIn,
  mainCheckoutOf,
  serverProof,
  real,
  repoBusy
} from './orca-plus-worktree-sweep-git.mjs'

// ---- side effects below ----

/** Every checkout Orca or git knows on this machine: a worktree holding one of them stays. */
function allCheckouts(orca) {
  const paths = new Set(orca.byPath.keys())
  for (const repo of orca.repos) {
    const listed = git(repo, 'worktree', 'list', '--porcelain')
    for (const wt of listed.ok ? parseWorktreePorcelain(listed.out) : []) {
      paths.add(real(wt.path))
    }
  }
  return [...paths]
}

/** The git half of the evidence: status, hidden tracked files, the proof it landed, its ignored files. */
function gitEvidence(ev, path, mainPath, branch, ctx) {
  ev.hasSubmodules = existsSync(join(path, '.gitmodules'))
  if (ev.hasSubmodules) {
    return
  }
  const status = readStatus(path)
  ev.dirtyCount = status ? status.dirty.length : null
  if (ev.dirtyCount === null) {
    return
  }
  const max = ctx.opts.maxCopyBytes
  if (ev.dirtyCount > 0) {
    // Why the idle test first: a worktree in use is not walked file by file.
    if (!isStale(ev)) {
      return
    }
    const changes = readChanges(path, max)
    ev.changedIdleMs = changes.newestMtime ? ctx.now - changes.newestMtime : null
    ev.unsaved = changes.why
    ev.changes = changes
    if (!isStale(ev)) {
      return
    }
  }
  const hidden = hiddenTracked(path)
  ev.hiddenCount = hidden ? hidden.length : null
  if (ev.hiddenCount !== 0) {
    return
  }
  ev.landedIn = landedIn(path, mainPath, branch)
  // Why only with --apply: a dry run changes no ref, remote-tracking ones included (Codex P2 24.11).
  if (!ev.landedIn && ctx.opts.fetch && ctx.opts.apply) {
    fetchOnce(mainPath, ctx.fetched)
    ev.landedIn = landedIn(path, mainPath, branch)
  }
  // Why --fetch gates it: network, like the fetch (a squash merge leaves no trace); owner 19.12: pushed goes too.
  ev.landedIn ||= ctx.opts.fetch ? serverProof(path, mainPath, branch) : null
  ev.landedIn ||= isStale(ev) ? staleProof(ev.idleMs, branch) : null
  if (ev.landedIn) {
    const manifest = inspectIgnored(path, status, max, { deep: true })
    ev.nestedCheckout = manifest.nested
    ev.ignoredUnreadable = manifest.unreadable
    ev.copyTooBig = !manifest.over
      ? null
      : manifest.bytes > max
        ? `over ${formatBytes(max)}`
        : `over ${MAX_COPY_FILES} files`
  }
}

function gatherRepo(mainPath, ctx) {
  const { orca, opts, now, procs } = ctx
  // Why: mid-rebase the base branch and its reflog are being rewritten; the proofs would read noise.
  if (repoBusy(mainPath)) {
    return [
      {
        repo: basename(mainPath),
        mainPath,
        path: mainPath,
        branch: null,
        head: null,
        orcaId: null,
        landedIn: null,
        reasons: ['repo is mid-rebase or merge — skipped tonight'],
        remove: false,
        skippedRepo: true
      }
    ]
  }
  const listed = git(mainPath, 'worktree', 'list', '--porcelain')
  if (!listed.ok) {
    return []
  }
  const rows = []
  for (const wt of parseWorktreePorcelain(listed.out)) {
    const path = real(wt.path)
    if (path === real(mainPath) || wt.prunable || !existsSync(path)) {
      continue
    }
    if (opts.worktrees.length > 0 && !opts.worktrees.includes(path)) {
      continue
    }
    const known = orca.byPath.get(path)
    const underRoot = !opts.root || path.startsWith(opts.root + sep)
    const ev = {
      isMain: false,
      bare: wt.bare,
      underRoot,
      locked: wt.locked,
      ...orcaEvidence(known, opts),
      // Why: a shell in Terminal.app, a Claude subagent or a run outside Orca is invisible to `orca worktree ps`.
      liveProcess: procs ? processInside(procs, path) : null,
      processesUnread: procs === null,
      // Why: git removes the folder whole, a nested worktree or a clone in an ignored folder with it.
      holdsCheckout: checkoutInside(ctx.checkouts, path),
      minIdleMs: opts.closedChat ? 0 : opts.idleHours * HOUR_MS,
      idleMs: null,
      staleMs: opts.staleDays * DAY_MS,
      changedIdleMs: null,
      unsaved: null,
      changes: null,
      dirtyCount: null,
      hiddenCount: null,
      landedIn: null,
      nestedCheckout: null,
      ignoredUnreadable: null,
      copyTooBig: null
    }
    // Why: the costly git checks run only once no cheap reason keeps it.
    if (keepReasons({ ...ev, dirtyCount: 0, hiddenCount: 0, landedIn: 'x' }).length === 0) {
      const touched = Math.max(known?.lastActivityAt ?? 0, gitTouchedAt(path))
      ev.idleMs = touched ? now - touched : null
      if (ev.idleMs === null || ev.idleMs >= ev.minIdleMs) {
        gitEvidence(ev, path, mainPath, wt.branch, ctx)
      }
    }
    const reasons = keepReasons(ev)
    const key = opts.closedChat ? checkoutKey(path, mainPath, wt.head, wt.branch, known) : null
    if (
      (opts.closedId && opts.closedId !== known?.id) ||
      (opts.afterMerge && opts.afterMerge !== key)
    ) {
      reasons.push('the closed workspace changed')
    }
    const retryKey =
      key && reasons.length === 1 && reasons[0] === 'has work not in the base branch'
        ? key
        : undefined
    rows.push({
      retryKey,
      repo: basename(mainPath),
      mainPath,
      path,
      branch: wt.branch,
      head: wt.head,
      orcaId: known?.id ?? null,
      orcaActivityAt: known?.lastActivityAt ?? 0,
      orcaOpenTab: known?.openTab ?? false,
      landedIn: ev.landedIn,
      // Set only for a stale worktree with uncommitted files: how many are saved before it goes.
      uncommitted: ev.changes ? ev.dirtyCount : 0,
      reasons,
      remove: reasons.length === 0
    })
  }
  return rows
}

/** The folder's entries that are folders; none when it cannot be read (a dangling link, no access). */
function subfolders(dir) {
  try {
    return readdirSync(dir).filter((name) => {
      try {
        return !name.startsWith('.') && statSync(join(dir, name)).isDirectory()
      } catch {
        return false
      }
    })
  } catch {
    return []
  }
}

/**
 * Folders under the root that git does not know as worktrees: listed for the owner, never deleted. An
 * entry it cannot read is passed over, so it never stops the night's removals (Codex P2 24.11).
 */
function strayFolders(root, knownPaths) {
  const out = []
  for (const project of subfolders(root)) {
    const projectDir = join(root, project)
    if (knownPaths.has(real(projectDir))) {
      continue
    }
    for (const child of subfolders(projectDir)) {
      const dir = join(projectDir, child)
      if (!knownPaths.has(real(dir)) && existsSync(join(dir, '.git'))) {
        out.push(dir)
      }
    }
  }
  return out
}

/** Copies go with their backup refs: after 30 days, those of saved uncommitted work after 90. */
function pruneAttic(attic, now, log) {
  if (!existsSync(attic)) {
    return
  }
  for (const day of readdirSync(attic)) {
    if (!/^\d{8}$/.test(day)) {
      continue
    }
    const dir = join(attic, day)
    const files = readdirSync(dir)
    const expired = files.filter((file) => isCopyExpired(day, file, now))
    if (expired.length === files.length && isCopyExpired(day, '', now)) {
      rmSync(dir, { recursive: true, force: true })
      log({ event: 'copies-expired', dir })
      continue
    }
    for (const file of expired) {
      rmSync(join(dir, file), { recursive: true, force: true })
      log({ event: 'copies-expired', file: join(dir, file) })
    }
  }
}

function pruneBackups(repos, now, log) {
  for (const repo of repos) {
    const refs = git(repo, 'for-each-ref', '--format=%(refname)', BACKUP_REF_PREFIX)
    if (!refs.ok || !refs.out) {
      continue
    }
    for (const ref of refs.out.split('\n')) {
      if (isBackupExpired(ref, now) && git(repo, 'update-ref', '-d', ref).ok) {
        log({ event: 'backup-expired', repo, ref })
      }
    }
  }
}

/** «.claude/worktrees/x» for a worktree inside its repo, the folder name for one elsewhere. */
function displayName(row) {
  const inside = relative(row.mainPath, row.path)
  return inside && !inside.startsWith('..') ? inside : basename(row.path)
}

/** Writes the week's report; `readTo` is how far into the log it read the chat closes. */
function writeReport(opts, now, rows, results, logFile) {
  const removed = results.filter((r) => r.result.ok)
  const failed = results.filter((r) => !r.result.ok)
  const kept = [
    ...rows.filter((r) => !r.remove && r.reasons[0] !== OUTSIDE_ROOT),
    ...failed.map((r) => ({
      ...r,
      reasons: [`removal failed at ${r.result.step}${r.result.err ? `: ${r.result.err}` : ''}`]
    }))
  ]
  const onClose = closesSince(logFile)
  const night = renderNight({
    now,
    removed: removed.map((r) => ({
      repo: r.repo,
      name: displayName(r),
      restore: r.result.restore
    })),
    kept: kept.map((r) => ({ repo: r.repo, name: displayName(r), reason: r.reasons[0] })),
    onClose,
    copies: removed.filter((r) => r.result.copy).length,
    attic: opts.attic.replace(homedir(), '~')
  })
  mkdirSync(opts.reportDir, { recursive: true })
  const file = join(opts.reportDir, `${isoWeek(now)}.md`)
  let existing = null
  try {
    existing = readFileSync(file, 'utf8')
  } catch {
    existing = null
  }
  writeFileSync(`${file}.part`, mergeWeekReport(existing, now, night))
  renameSync(`${file}.part`, file)
  return { file, readTo: onClose.readTo }
}

/**
 * The repos to sweep: Orca's local git projects; `--repo` narrows them (a test repo, one project) and
 * `--worktree` to the repos those worktrees belong to — among Orca's, unless `--repo` names them.
 */
function sweptRepos(opts, orca) {
  const named = opts.repos.filter((repo) => {
    const ok = isMainCheckout(repo)
    if (!ok) {
      console.error(`worktree-sweep: ${repo} is not the main checkout of its repo — skipped`)
    }
    return ok
  })
  const allowed = opts.repos.length > 0 ? named : orca.repos
  if (opts.worktrees.length === 0) {
    return allowed
  }
  return [...new Set(opts.worktrees.map(mainCheckoutOf))].filter((repo) => allowed.includes(repo))
}

function sweep(opts, now, log, logFile) {
  const orca = readOrcaPatiently(opts)
  if (!orca) {
    reportNoOrca(opts, log)
    return null
  }
  const repos = sweptRepos(opts, orca)
  const ctx = {
    orca,
    opts,
    now,
    log,
    procs: readProcesses(),
    fetched: new Set(),
    checkouts: allCheckouts(orca)
  }
  const rows = repos.flatMap((repo) => gatherRepo(repo, ctx))
  const workspaces = opts.root ?? real(join(homedir(), 'orca', 'workspaces'))
  const known = new Set([...orca.byPath.keys(), ...ctx.checkouts, ...rows.map((r) => r.path)])
  const strays = opts.worktrees.length > 0 ? [] : strayFolders(workspaces, known)
  const results = []
  let report = null
  if (opts.apply) {
    for (const row of rows.filter((r) => r.remove)) {
      const result = removeOne(row, ctx)
      if (!result.ok) {
        log({
          event: 'failed',
          trigger: opts.closedChat ? 'chat-close' : 'sweep',
          repo: row.repo,
          path: row.path,
          step: result.step,
          err: result.err
        })
      }
      results.push({ ...row, result })
    }
    if (opts.closedChat) {
      for (const row of rows.filter((r) => !r.remove)) {
        log({
          event: 'kept',
          trigger: 'chat-close',
          repo: row.repo,
          path: row.path,
          reasons: row.reasons
        })
      }
    }
    if (!opts.worktrees.length) {
      for (const repo of repos) {
        git(repo, 'worktree', 'prune')
      }
      pruneBackups(repos, now, log)
      pruneAttic(opts.attic, now, log)
    }
    // Why the marker only with a report: the next one reads the log from here, so no close is lost (Codex P3 24.11).
    if (opts.reportDir && !opts.closedChat && reportDue(opts, now, results, logFile)) {
      const written = writeReport(opts, now, rows, results, logFile)
      report = written.file
      log({
        event: 'run',
        trigger: 'sweep',
        removed: results.filter((r) => r.result.ok).length,
        readTo: written.readTo
      })
    }
  }
  return { rows, strays, results, report }
}

async function main() {
  // Why: Orca+ runs this with its Electron as Node; git, tar and the orca CLI must not inherit that.
  delete process.env.ELECTRON_RUN_AS_NODE
  const opts = parseArgs(process.argv.slice(2))
  const now = Date.now()
  const logFile = opts.logFile ?? join(homedir(), 'Library', 'Logs', 'orca-plus-worktree-sweep.log')
  const log = (row) => {
    if (!opts.apply) {
      return
    }
    mkdirSync(dirname(logFile), { recursive: true })
    appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`)
  }
  // Custom build (rollback-copies): one profile copy per machine, even when Orca cannot be read (owner 21.12).
  const fullRun = !opts.root && !opts.repos.length && !opts.worktrees.length && !opts.closedChat
  // ORCA_PLUS_SWEEP_ROLLBACK_HOME: tests point it at a temp folder so a test run never touches the real copies.
  const rollbackHome = process.env.ORCA_PLUS_SWEEP_ROLLBACK_HOME || homedir()
  // Why a lazy import and catch: a closed-chat run never needs it, and its failure must not stop the sweep.
  let rollback = null
  let describeRollback = null
  if (fullRun) {
    try {
      const helper = await import('./orca-plus-rollback-copies.mjs')
      describeRollback = helper.describe
      rollback = helper.pruneRollbackCopies({ home: rollbackHome, apply: opts.apply, log })
    } catch (error) {
      rollback = { error: error.message, copies: [], remove: [], removed: [], failed: [] }
      log({ event: 'rollback-copies-failed', err: error.message })
    }
  }
  const swept = sweep(opts, now, log, logFile)
  if (!swept) {
    // Why: the rollback result is reported even on a night Orca cannot be read.
    if (rollback) {
      console.log(
        opts.json
          ? JSON.stringify({ apply: opts.apply, skipped: 'no Orca', rollback }, null, 1)
          : describeRollback
            ? describeRollback(rollback, opts.apply).join('\n')
            : `Rollback copies: FAILED — ${rollback.error}`
      )
    }
    // Why exitCode: process.exit can cut a piped report short.
    process.exitCode = opts.apply ? 0 : 1
    return
  }
  const { rows, strays, results, report } = swept
  if (opts.json) {
    console.log(
      JSON.stringify(
        { apply: opts.apply, root: opts.root, rows, strays, results, report, rollback },
        null,
        1
      )
    )
    return
  }
  const goes = rows.filter((r) => r.remove)
  const stays = rows.filter((r) => !r.remove && r.reasons[0] !== OUTSIDE_ROOT)
  const count = opts.apply ? results.filter((r) => r.result.ok).length : goes.length
  console.log(
    `${opts.apply ? 'Removed' : 'Would remove'} ${count} of ${rows.length} worktrees${opts.root ? ` under ${opts.root}` : ''}`
  )
  for (const r of goes) {
    const res = results.find((x) => x.path === r.path)?.result
    const tail = res && !res.ok ? `  FAILED at ${res.step}: ${res.err}` : ''
    console.log(
      `  - ${r.repo} · ${displayName(r)} [${r.branch ?? 'detached'}] → ${r.landedIn}${r.uncommitted ? `; ${r.uncommitted} uncommitted file(s) saved first` : ''}${tail}`
    )
    if (res?.restore) {
      console.log(`    restore: ${res.restore}`)
    }
  }
  console.log(`Stays: ${stays.length}`)
  for (const r of stays) {
    console.log(`  · ${r.repo} · ${displayName(r)} — ${r.reasons.join('; ')}`)
  }
  if (strays.length) {
    console.log(`Folders git does not know as worktrees (left alone): ${strays.length}`)
    for (const s of strays) {
      console.log(`  ? ${s}`)
    }
  }
  if (report) {
    console.log(`Report: ${report}`)
  }
  if (rollback) {
    console.log(
      describeRollback
        ? describeRollback(rollback, opts.apply).join('\n')
        : `Rollback copies: FAILED — ${rollback.error}`
    )
  }
}

if (process.argv[1] && real(process.argv[1]) === real(import.meta.filename)) {
  main().catch((error) => {
    console.error(`worktree-sweep: ${error.message}`)
    process.exit(2)
  })
}
