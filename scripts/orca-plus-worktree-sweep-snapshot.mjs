// Custom build (worktree-sweep): the uncommitted work of a stale worktree for
// scripts/orca-plus-worktree-sweep.mjs — read, saved as a commit a backup ref can hold (the worktree's
// index and branch stay), checked file by file, cleared before the removal and put back if it fails.
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { formatBytes, isCachePath, isSecretName } from './orca-plus-worktree-sweep-rules.mjs'
import { git, gitRaw, run } from './orca-plus-worktree-sweep-git.mjs'
import { MAX_COPY_FILES } from './orca-plus-worktree-sweep-files.mjs'

const UNMERGED = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
const IDENTITY = {
  GIT_AUTHOR_NAME: 'worktree-sweep',
  GIT_AUTHOR_EMAIL: 'worktree-sweep@localhost',
  GIT_COMMITTER_NAME: 'worktree-sweep',
  GIT_COMMITTER_EMAIL: 'worktree-sweep@localhost'
}

const stat = (path) => {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

/** A deleted file has no time of its own: its nearest folder still there changed when it went. */
function changedAt(wtPath, rel) {
  let path = join(wtPath, rel)
  while (path !== wtPath && !stat(path)) {
    path = dirname(path)
  }
  return stat(path)?.mtimeMs ?? 0
}

/**
 * Every changed file, one by one (`tracked`, `untracked`), the untracked likely secrets apart (`secrets`,
 * kept out of git), the newest of their times, and `why` they cannot all be saved, or null.
 */
export function readChanges(wtPath, maxBytes) {
  const out = {
    tracked: [],
    untracked: [],
    secrets: [],
    caches: [],
    newestMtime: 0,
    why: null,
    sig: ''
  }
  const status = gitRaw(
    wtPath,
    'status',
    '--porcelain',
    '-z',
    '--untracked-files=all',
    '--no-renames'
  )
  if (!status.ok) {
    out.why = 'git status unreadable'
    return out
  }
  const gitDir = git(wtPath, 'rev-parse', '--absolute-git-dir').out
  if (['REVERT_HEAD', 'sequencer'].some((mark) => existsSync(join(gitDir, mark)))) {
    out.why = 'unfinished revert or sequence'
  }
  const sig = []
  let bytes = 0
  let count = 0
  for (const entry of status.out.split('\0')) {
    if (entry.length < 4) {
      continue
    }
    const code = entry.slice(0, 2)
    const path = entry.slice(3)
    // Why: a name that is not UTF-8 reads back as another one; tar and git lists take one name a line.
    if (path.includes('\uFFFD') || path.includes('\n')) {
      out.why ??= `a file name that cannot be read back: ${JSON.stringify(path)}`
      continue
    }
    const info = stat(join(wtPath, path))
    if (path.endsWith('/') || info?.isDirectory()) {
      out.why ??= `holds another checkout: ${path}`
      continue
    }
    if (code === '??' && isCachePath(path)) {
      out.caches.push(path)
      continue
    }
    if (UNMERGED.has(code)) {
      out.why ??= 'unfinished merge (unmerged files)'
    }
    const added = code === '??' || code[0] === 'A' || code[1] === 'A'
    const secret = added && isSecretName(path)
    // Why: a special file (socket, pipe) has no content git or tar could keep.
    if (info && !info.isFile() && !info.isSymbolicLink()) {
      out.why ??= `a special file: ${path}`
      continue
    }
    if (code !== '??') {
      out.tracked.push({ path, secret })
    }
    if (secret && info) {
      out.secrets.push(path)
    } else if (code === '??') {
      out.untracked.push(path)
    }
    if (added && info) {
      bytes += info.size
      count += 1
    }
    out.newestMtime = Math.max(out.newestMtime, changedAt(wtPath, path))
    sig.push(`${code}\t${path}\t${info?.size}\t${info?.mtimeMs}`)
  }
  if (bytes > maxBytes || count > MAX_COPY_FILES) {
    out.why ??= `untracked files over ${bytes > maxBytes ? formatBytes(maxBytes) : `${MAX_COPY_FILES} files`}`
  }
  out.sig = sig.join('\n')
  return out
}

const nul = (paths) => paths.map((path) => `${path}\0`).join('')

/** The paths git holds: everything but secrets, each once (`git rm --cached` lists one path twice). */
const gitPaths = (changes) => [
  ...new Set([...changes.tracked.filter((t) => !t.secret).map((t) => t.path), ...changes.untracked])
]

/**
 * A commit whose tree is the working tree (secrets left out) on top of HEAD; its second parent is the
 * index, when that differs from both. Built through a copy of the index, then checked: every changed file,
 * as a checkout would write it, must equal the file on disk. `{ ok, commit }` or `{ ok: false, err }`.
 */
export function saveChanges(wtPath, head, changes) {
  const dir = mkdtempSync(join(tmpdir(), 'sweep-index-'))
  try {
    const env = { ...IDENTITY, GIT_INDEX_FILE: join(dir, 'index') }
    const index = git(wtPath, 'rev-parse', '--path-format=absolute', '--git-path', 'index')
    copyFileSync(index.out, env.GIT_INDEX_FILE)
    const step = (args, input) => {
      const res = run('git', ['-C', wtPath, ...args], { env, input })
      if (!res.ok) {
        throw new Error(`git ${args[0]}: ${res.err}`)
      }
      return res.out
    }
    const secrets = [
      ...changes.tracked.filter((t) => t.secret).map((t) => t.path),
      ...changes.secrets
    ]
    if (secrets.length > 0) {
      step(['update-index', '--force-remove', '-z', '--stdin'], nul(secrets))
    }
    const staged = step(['write-tree'])
    const paths = gitPaths(changes)
    if (paths.length > 0) {
      step(['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], nul(paths))
    }
    const tree = step(['write-tree'])
    const parents = ['-p', head]
    if (staged !== tree && staged !== step(['rev-parse', `${head}^{tree}`])) {
      parents.push(
        '-p',
        step(['commit-tree', staged, '-p', head, '-m', 'worktree-sweep: staged files'])
      )
    }
    const commit = step([
      'commit-tree',
      tree,
      ...parents,
      '-m',
      'worktree-sweep: uncommitted files'
    ])
    const differs = firstDifference(wtPath, commit, paths)
    return differs
      ? { ok: false, err: `the saved copy differs from the file: ${differs}` }
      : { ok: true, commit }
  } catch (error) {
    return { ok: false, err: error.message }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The first of `paths` whose content in `commit`, filtered as a checkout does, is not the file's; or null. */
function firstDifference(wtPath, commit, paths) {
  for (const path of paths) {
    const info = stat(join(wtPath, path))
    const listed = gitRaw(wtPath, '--literal-pathspecs', 'ls-tree', '-z', commit, '--', path)
    if (!listed.ok || (info === null) !== (listed.out === '')) {
      return path
    }
    if (!info) {
      continue
    }
    const [mode, , sha] = listed.out.split(/\s/)
    if ((mode === '120000') !== info.isSymbolicLink()) {
      return path
    }
    const saved = execFileSync(
      'git',
      [
        '-C',
        wtPath,
        'cat-file',
        ...(info.isSymbolicLink() ? ['blob', sha] : ['--filters', `--path=${path}`, sha])
      ],
      { maxBuffer: 1024 ** 3 }
    )
    const file = join(wtPath, path)
    const onDisk = info.isSymbolicLink() ? Buffer.from(readlinkSync(file)) : readFileSync(file)
    if (!saved.equals(onDisk)) {
      return path
    }
  }
  return null
}

// Why no hooks: a path checkout runs post-checkout, and a repo's hook must not write into a leaving worktree.
const restore = (wtPath, args, paths) =>
  run(
    'git',
    [
      '-C',
      wtPath,
      '--literal-pathspecs',
      '-c',
      'core.hooksPath=/dev/null',
      'restore',
      ...args,
      '--pathspec-from-file=-',
      '--pathspec-file-nul'
    ],
    { input: nul(paths) }
  )

/**
 * Makes the worktree clean enough for a removal without --force: untracked caches (`loose`, from git
 * status) and the saved changes leave, nothing else — a file written since the check makes git refuse.
 * `copied` are the ignored files in the tar, for a changed .gitignore that no longer hides them. Each
 * removed link goes into `links`, filled as it goes so a failure halfway can still put them back.
 */
export function clearWorktree(wtPath, { loose, changes, copied, links }) {
  // Caches inside an untracked folder are listed only file by file, by readChanges.
  for (const entry of [...loose, ...(changes?.caches ?? [])]) {
    const path = join(wtPath, entry.replace(/\/+$/, ''))
    const info = stat(path)
    if (info?.isSymbolicLink()) {
      links.push([readlinkSync(path), path])
      unlinkSync(path)
    } else if (info) {
      // rm never follows a link it finds inside.
      rmSync(path, { recursive: true, force: true })
    }
  }
  if (changes) {
    const tracked = [...new Set(changes.tracked.map((t) => t.path))]
    if (tracked.length > 0) {
      restore(wtPath, ['--source=HEAD', '--staged', '--worktree'], tracked)
    }
    for (const path of [...changes.untracked, ...changes.secrets]) {
      if (!tracked.includes(path)) {
        rmSync(join(wtPath, path), { force: true })
      }
    }
    const left = gitRaw(wtPath, 'status', '--porcelain', '-z', '--untracked-files=all')
    const held = new Set(copied)
    for (const entry of left.out.split('\0')) {
      if (entry.startsWith('?? ') && held.has(entry.slice(3))) {
        rmSync(join(wtPath, entry.slice(3)), { force: true })
      }
    }
  }
}

/** Puts a cleared worktree back after a removal that failed. */
export function putBack(wtPath, { links, commit, changes, copy }) {
  if (commit) {
    // Why one path a call: one that matches nothing (added, then deleted) would stop the others.
    for (const path of gitPaths(changes)) {
      restore(wtPath, [`--source=${commit}`, '--worktree'], [path])
    }
    const index = git(wtPath, 'rev-parse', '--verify', '-q', `${commit}^2`)
    for (const { path } of changes.tracked) {
      restore(wtPath, [`--source=${index.ok ? index.out : commit}`, '--staged'], [path])
    }
  }
  if (copy) {
    // -k: a file still there is newer than its copy.
    run('tar', ['-xzkf', copy, '-C', wtPath])
  }
  for (const [target, path] of links) {
    if (!stat(path)) {
      symlinkSync(target, path)
    }
  }
}

/** How to bring the saved work back, as uncommitted files again. */
export function restoreHint(repo, ref, copy) {
  const tar = copy ? ` && tar -xzf "${copy}" -C <dir>` : ''
  return `git -C ${repo} -c core.autocrlf=false worktree add <dir> ${ref} && git -C <dir> reset -q HEAD^1${tar}`
}
