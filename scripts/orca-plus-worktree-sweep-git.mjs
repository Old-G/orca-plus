// Custom build (worktree-sweep): what git says about a worktree for scripts/orca-plus-worktree-sweep.mjs —
// when it last moved, whether its work is in the base branch, whether its repo is mid-rebase.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  DAY_MS,
  firstReflogCommit,
  lastReflogAt,
  parseWorktreePorcelain,
  pushedProof,
  subjectsLanded
} from './orca-plus-worktree-sweep-rules.mjs'

export function run(cmd, args, opts = {}) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      input: opts.input,
      timeout: opts.timeout ?? 120_000,
      // Why SIGKILL on a deadline: a child that ignores SIGTERM keeps a sync call waiting past it.
      killSignal: opts.killSignal ?? 'SIGTERM',
      maxBuffer: 256 * 1024 * 1024,
      cwd: opts.cwd,
      env: opts.env ? { ...process.env, ...opts.env } : undefined
    })
    // `raw`: porcelain lines start with a space that trim() would eat.
    return { ok: true, out: opts.raw ? out : out.trim() }
  } catch (error) {
    return {
      ok: false,
      out: String(error.stdout ?? '').trim(),
      err: String(error.stderr ?? error.message).trim()
    }
  }
}

export const git = (cwd, ...args) => run('git', ['-C', cwd, ...args])

/**
 * `git fetch origin` that can neither ask nor hang: no prompt, askpass or credential dialog (a remote that
 * wants a password just fails), ssh in batch mode, killed at 60 s. It writes no FETCH_HEAD, fetches no
 * tags and prunes nothing, so a local tag or branch never goes because of it (Codex P2 24.11).
 */
export function fetchOrigin(mainPath) {
  return run(
    'git',
    [
      '-C',
      mainPath,
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-prune',
      '--no-write-fetch-head',
      'origin'
    ],
    quietRemote(mainPath)
  )
}

/** Options for a git command that talks to origin and can neither ask nor hang. */
function quietRemote(mainPath) {
  return {
    timeout: 60_000,
    killSignal: 'SIGKILL',
    env: {
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: 'false',
      SSH_ASKPASS: 'false',
      SSH_ASKPASS_REQUIRE: 'never',
      GCM_INTERACTIVE: 'never',
      ...batchSsh(mainPath)
    }
  }
}

const silentOrigins = new Set()

/**
 * `origin/<name>` when the branch tracks origin and the server's branch is exactly HEAD (nothing unpushed;
 * no ancestry walk, which could fetch in a partial clone), else null. Asked of the server from the worktree:
 * a remote-tracking ref outlives a branch deleted there. An origin that failed once is not asked again.
 */
export function pushedUpstream(wtPath, branch) {
  if (!branch) {
    return null
  }
  const fmt = '%(upstream:remotename)%00%(upstream:remoteref)'
  const up = git(wtPath, 'for-each-ref', `--format=${fmt}`, `refs/heads/${branch}`)
  const [remote, ref] = up.ok ? up.out.split('\0') : []
  const url = git(wtPath, 'remote', 'get-url', 'origin')
  if (
    remote !== 'origin' ||
    !ref?.startsWith('refs/heads/') ||
    !url.ok ||
    silentOrigins.has(url.out)
  ) {
    return null
  }
  const ls = run('git', ['-C', wtPath, 'ls-remote', 'origin', ref], quietRemote(wtPath))
  if (!ls.ok) {
    silentOrigins.add(url.out)
  }
  const line = ls.ok ? ls.out.split('\n').find((l) => l.endsWith(`\t${ref}`)) : null
  const head = git(wtPath, 'rev-parse', 'HEAD')
  return line && head.ok && line.split('\t')[0] === head.out
    ? `origin/${ref.slice('refs/heads/'.length)}`
    : null
}

/** HEAD never moved since the worktree was made: the reflog starts at its creation and every entry is HEAD. */
function untouchedSinceMade(wtPath) {
  const gitDir = git(wtPath, 'rev-parse', '--absolute-git-dir')
  try {
    const lines = readFileSync(join(gitDir.out, 'logs', 'HEAD'), 'utf8')
      .trimEnd()
      .split('\n')
    const head = git(wtPath, 'rev-parse', 'HEAD').out
    return gitDir.ok && /^0+ /.test(lines[0]) && lines.every((l) => l.split(' ')[1] === head)
  } catch {
    return false
  }
}

/** The pushed-branch proof (see pushedProof); the server is asked only once 2 days have passed. */
export function pushedLanding(wtPath, branch, idleMs) {
  if (idleMs === null || idleMs < 2 * DAY_MS) {
    return null
  }
  const upstream = pushedUpstream(wtPath, branch)
  const ownCommits = upstream && untouchedSinceMade(wtPath) ? 0 : null
  return pushedProof({ upstream, ownCommits, idleMs })
}

/**
 * The repo's own ssh command (inherited GIT_SSH_COMMAND, else core.sshCommand, else plain ssh) told to run
 * in batch mode, so a repo-specific identity still applies and a passphrase is never asked for (Codex P2
 * 24.11, third review). A GIT_SSH program takes no options; it is left as it is.
 */
function batchSsh(mainPath) {
  const own =
    process.env.GIT_SSH_COMMAND || git(mainPath, 'config', '--get', 'core.sshCommand').out || ''
  if (!own && process.env.GIT_SSH) {
    return {}
  }
  return { GIT_SSH_COMMAND: `${own || 'ssh'} -o BatchMode=yes -o ConnectTimeout=20` }
}

/**
 * The folder is the main checkout of its own repo: git run there finds this folder as the top, and its git
 * dir is the repo's common dir (a linked worktree's is `.git/worktrees/<name>`; `--separate-git-dir` keeps
 * it elsewhere, which is fine). A folder project inside another repo (`/src/acme/docs`) is not (Codex P1 24.11).
 */
export function isMainCheckout(path) {
  const top = git(path, 'rev-parse', '--show-toplevel')
  const dirs = git(path, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir')
  if (!top.ok || !dirs.ok) {
    return false
  }
  const [gitDir, commonDir] = dirs.out.split('\n')
  return real(top.out) === path && !!gitDir && real(gitDir) === real(commonDir)
}
export const gitRaw = (cwd, ...args) => run('git', ['-C', cwd, ...args], { raw: true })
export const verified = (cwd, ref) => git(cwd, 'rev-parse', '--verify', '-q', `${ref}^{commit}`).ok

/** Branches the work should have landed in: the main checkout's branch, the remote default, main/master. */
export function baseBranches(mainPath, wtPath) {
  const names = []
  const head = git(mainPath, 'rev-parse', '--abbrev-ref', 'HEAD')
  if (head.ok && head.out !== 'HEAD') {
    names.push(head.out)
  }
  const remoteHead = git(wtPath, 'symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD')
  if (remoteHead.ok && remoteHead.out) {
    names.push(remoteHead.out, remoteHead.out.replace(/^origin\//, ''))
  }
  names.push('main', 'master', 'origin/main', 'origin/master')
  return [...new Set(names)].filter((name) => verified(wtPath, name))
}

export function worktreeStart(wtPath) {
  const gitDir = git(wtPath, 'rev-parse', '--absolute-git-dir')
  if (!gitDir.ok) {
    return null
  }
  try {
    return firstReflogCommit(readFileSync(join(gitDir.out, 'logs', 'HEAD'), 'utf8'))
  } catch {
    return null
  }
}

/**
 * Which base already holds everything on HEAD, with the proof, or null. Proofs, cheapest first:
 * HEAD is an ancestor; merging HEAD would change nothing; HEAD was once in the base (its reflog — the
 * base was later rebased); every commit made in the worktree is in the base as the same patch, or — the
 * base rebased and fixups squashed after its reflog expired — by a descriptive subject, the commit the
 * worktree started at included.
 */
export function landedIn(wtPath, mainPath, branch) {
  const bases = baseBranches(mainPath, wtPath).filter((b) => b !== branch)
  for (const base of bases) {
    if (git(wtPath, 'merge-base', '--is-ancestor', 'HEAD', base).ok) {
      return `${base} (merged)`
    }
  }
  for (const base of bases) {
    const merged = git(wtPath, 'merge-tree', '--write-tree', '--no-messages', base, 'HEAD')
    const baseTree = git(wtPath, 'rev-parse', `${base}^{tree}`)
    if (merged.ok && baseTree.ok && merged.out.split('\n')[0] === baseTree.out) {
      return `${base} (same content)`
    }
  }
  const head = git(wtPath, 'rev-parse', 'HEAD').out
  for (const base of bases) {
    const fork = git(wtPath, 'merge-base', '--fork-point', base, 'HEAD')
    if (fork.ok && fork.out === head) {
      return `${base} (was in it before a rebase)`
    }
  }
  const start = worktreeStart(wtPath)
  if (!start || !git(wtPath, 'merge-base', '--is-ancestor', start, 'HEAD').ok) {
    return null
  }
  const own = git(wtPath, 'log', '--format=%s', `${start}..HEAD`)
  const startSubject = git(wtPath, 'log', '-1', '--format=%s', start)
  if (!own.ok || !startSubject.ok) {
    return null
  }
  const ownSubjects = own.out ? own.out.split('\n') : []
  for (const base of bases) {
    const baseLog = git(wtPath, 'log', '--format=%s', base, '-n', '20000')
    if (!baseLog.ok) {
      continue
    }
    const baseSubjects = baseLog.out.split('\n')
    const startInBase =
      git(wtPath, 'merge-base', '--is-ancestor', start, base).ok ||
      subjectsLanded([startSubject.out], baseSubjects)
    if (!startInBase) {
      continue
    }
    if (ownSubjects.length === 0) {
      return `${base} (no commits of its own)`
    }
    // `git cherry base HEAD start`: «-» = the same patch is in the base (rebased or cherry-picked).
    const cherry = git(wtPath, 'cherry', base, 'HEAD', start)
    if (cherry.ok && cherry.out && cherry.out.split('\n').every((l) => l.startsWith('- '))) {
      return `${base} (every commit as the same patch)`
    }
    if (subjectsLanded(ownSubjects, baseSubjects)) {
      return `${base} (every commit by subject)`
    }
  }
  return null
}

/** Host and `group/name` of a remote URL (scp-style or URL), so gh/glab ask this repo, never a default. */
export function remoteRepo(url) {
  const m =
    /^(?:[\w.+-]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/.exec(url.trim()) ??
    null
  return m && m[2].includes('/') ? { host: m[1].toLowerCase(), path: m[2] } : null
}

/**
 * The host gh/glab must ask for a remote's host, which may be an ssh alias (`ssh -G` reads the config, no
 * connection). The ssh-over-443 hosts are not where the APIs live.
 */
const SSH_443 = new Map([
  ['altssh.gitlab.com', 'gitlab.com'],
  ['ssh.github.com', 'github.com']
])
export function apiHost(host, user = '', resolve = sshHostname) {
  const dest = user && /^[\w.-]+$/.test(user) ? `${user}@${host}` : host
  const resolved = /^[a-z0-9][\w.-]*$/i.test(host) ? (resolve(dest) ?? host) : host
  return SSH_443.get(resolved) ?? resolved
}

function sshHostname(alias) {
  const res = run('ssh', ['-G', alias], { timeout: 10_000, killSignal: 'SIGKILL' })
  const line = res.ok ? res.out.split('\n').find((l) => l.startsWith('hostname ')) : null
  return line ? line.slice('hostname '.length).trim().toLowerCase() || null : null
}

/**
 * A merge request from this branch merged on the server (squash or merge, branch deleted after) whose
 * head is exactly this worktree's HEAD, into a base branch. The commit hash match is the proof: later
 * commits on the branch would not match. Needs `glab` (GitLab) or `gh` (GitHub) signed in; any failure
 * reads as «not proven».
 */
export function mergedOnServer(wtPath, mainPath, branch) {
  if (!branch) {
    return null
  }
  const head = git(wtPath, 'rev-parse', 'HEAD').out
  const url = git(wtPath, 'remote', 'get-url', 'origin').out
  const remote = remoteRepo(url)
  if (!remote) {
    return null
  }
  if (!/^https?:\/\//i.test(url)) {
    // Why: an ssh remote may name an alias; a repo's own ssh command may read another config — unproven.
    if (git(wtPath, 'config', '--get', 'core.sshCommand').ok) {
      return null
    }
    const user = /^(?:ssh:\/\/)?([^@/:]+)@/.exec(url)?.[1] ?? ''
    remote.host = apiHost(remote.host, user)
  }
  const targets = new Set(baseBranches(mainPath, wtPath).map((b) => b.replace(/^origin\//, '')))
  const opts = { cwd: wtPath, timeout: 30_000, killSignal: 'SIGKILL' }
  let merged = []
  try {
    if (remote.host === 'github.com') {
      const res = run(
        'gh',
        [
          'pr',
          'list',
          '--repo',
          `${remote.host}/${remote.path}`,
          '--head',
          branch,
          '--state',
          'merged',
          '--json',
          'headRefOid,baseRefName'
        ],
        opts
      )
      merged = res.ok
        ? JSON.parse(res.out).map((m) => ({ sha: m.headRefOid, target: m.baseRefName }))
        : []
    } else {
      const res = run(
        'glab',
        [
          'api',
          '--hostname',
          remote.host,
          `projects/${encodeURIComponent(remote.path)}/merge_requests?state=merged&per_page=20&source_branch=${encodeURIComponent(branch)}`
        ],
        opts
      )
      merged = res.ok
        ? JSON.parse(res.out).map((m) => ({ sha: m.sha, target: m.target_branch }))
        : []
    }
  } catch {
    return null
  }
  const hit = merged.find((m) => m.sha === head && targets.has(m.target))
  return hit ? `${hit.target} (merge request merged on the server)` : null
}

export function mtimeMs(path) {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

/**
 * When HEAD last moved — a commit, checkout or reset. Read from the reflog's newest entry, not file
 * times: every `git status` (Orca polls it) rewrites `index`, and gc/reflog expiry rewrites logs/HEAD.
 */
export function gitTouchedAt(wtPath) {
  const gitDir = git(wtPath, 'rev-parse', '--absolute-git-dir')
  if (!gitDir.ok) {
    return 0
  }
  let reflogAt = 0
  try {
    reflogAt = lastReflogAt(readFileSync(join(gitDir.out, 'logs', 'HEAD'), 'utf8'))
  } catch {
    reflogAt = 0
  }
  return Math.max(reflogAt, mtimeMs(join(gitDir.out, 'HEAD')))
}

export function real(path) {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** A rebase, merge or cherry-pick under way in the repo (an upstream sync rewriting its base, say). */
export function repoBusy(mainPath) {
  const common = git(mainPath, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  if (!common.ok) {
    return true
  }
  const marks = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD']
  const dirs = [common.out]
  const wtDir = join(common.out, 'worktrees')
  if (existsSync(wtDir)) {
    dirs.push(...readdirSync(wtDir).map((d) => join(wtDir, d)))
  }
  return dirs.some((dir) => marks.some((mark) => existsSync(join(dir, mark))))
}

/**
 * Deletes the removed worktree's branch, only at the tip that was backed up (one that moved meanwhile
 * stays) and only when no other checkout has it out — a forced second checkout or the main one would be
 * left on an unborn HEAD (Codex P1 24.11), and a rebase under way shows a detached HEAD in place of the
 * branch it rewrites (third review). Its config (upstream, pushRemote) goes with it, as `git branch -D`
 * does, so a later branch of the same name does not push where this one did. True when none is left.
 */
export function deleteBranch(row) {
  if (!row.branch || !verified(row.mainPath, `refs/heads/${row.branch}`)) {
    return true
  }
  const listed = git(row.mainPath, 'worktree', 'list', '--porcelain')
  const usedElsewhere =
    !listed.ok ||
    repoBusy(row.mainPath) ||
    parseWorktreePorcelain(listed.out).some(
      (wt) => real(wt.path) !== row.path && wt.branch === row.branch
    )
  if (
    usedElsewhere ||
    !git(row.mainPath, 'update-ref', '-d', `refs/heads/${row.branch}`, row.head).ok
  ) {
    return false
  }
  git(row.mainPath, 'config', '--remove-section', `branch.${row.branch}`)
  return true
}

/** Merge proof read from the host (an MR/PR) or a pushed branch left idle; network, so only with --fetch. */
export function serverProof(wtPath, mainPath, branch, idleMs) {
  return mergedOnServer(wtPath, mainPath, branch) ?? pushedLanding(wtPath, branch, idleMs)
}

/** Why a pushed-branch removal must stop now: the server no longer has HEAD there; null otherwise. */
export function pushedGone(row) {
  const pushed = row.landedIn?.includes('(pushed, ')
  return pushed && !pushedUpstream(row.path, row.branch)
    ? 'its branch on origin no longer is HEAD'
    : null
}
