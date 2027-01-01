// Custom build (worktree-sweep): scripts/orca-plus-worktree-sweep.mjs end to end on a scratch repo, with a
// stub `orca` (ORCA_PLUS_SWEEP_ORCA) that answers from a fixture. Run:
//   node --test scripts/orca-plus-worktree-sweep.e2e.test.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  lutimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'

const SCRIPT = join(import.meta.dirname, 'orca-plus-worktree-sweep.mjs')
const OLD = new Date(Date.now() - 3 * 86_400_000)
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_DATE: OLD.toISOString(),
  GIT_COMMITTER_DATE: OLD.toISOString(),
  GIT_AUTHOR_NAME: 'Ann',
  GIT_AUTHOR_EMAIL: 'ann@acme.example',
  GIT_COMMITTER_NAME: 'Ann',
  GIT_COMMITTER_EMAIL: 'ann@acme.example'
}

const STUB = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
const fixture = JSON.parse(readFileSync(process.env.SWEEP_STUB_FIXTURE, 'utf8'))
const args = process.argv.slice(2).filter((arg) => arg !== '--json')
appendFileSync(fixture.calls, args.join(' ') + '\\n')
const out = (result) => console.log(JSON.stringify({ ok: true, result }))
const verb = args.slice(0, 2).join(' ')
if (verb === 'worktree list') out({ worktrees: fixture.list })
else if (verb === 'repo list') out({ repos: fixture.repos })
else if (verb === 'worktree ps') {
  const n = readFileSync(fixture.calls, 'utf8').split('\\n').filter((l) => l.startsWith('worktree ps')).length
  if (fixture.hooks?.['ps:' + n]) execSync(fixture.hooks['ps:' + n])
  out({ worktrees: fixture.ps })
} else if (verb === 'worktree rm') {
  if (fixture.refuse) process.exit(1)
  const id = args[args.indexOf('--worktree') + 1].slice(3)
  const row = fixture.list.find((w) => w.id === id)
  execSync('git -C ' + JSON.stringify(fixture.main) + ' worktree remove ' + JSON.stringify(row.path))
  out({ removed: true })
} else process.exit(1)
`

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { env: GIT_ENV, encoding: 'utf8' }).trim()
}

function write(path, body) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
}

/** A repo with one commit on main; worktrees are added off it, all stamped three days ago. */
function scratch() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sweep-e2e-')))
  const main = join(dir, 'acme')
  mkdirSync(main)
  git(main, 'init', '-q', '-b', 'main')
  write(join(main, '.gitignore'), '*.csv\nstate/\n.claude/worktrees/\n')
  write(join(main, 'build', 'keep.txt'), 'tracked\n')
  write(join(main, 'docs', 'index.md'), '# Acme\n')
  git(main, 'add', '.')
  git(main, 'commit', '-q', '-m', 'acme: the first commit of the scratch repo')
  const add = (name, path = join(dir, 'wt', name)) => {
    git(main, 'worktree', 'add', '-q', '-b', name, path, 'main')
    return path
  }
  return { dir, main, add }
}

/** Git's own activity stamps of every worktree set three days back, so the day of quiet has passed. */
function ageWorktrees(main) {
  const admin = join(main, '.git', 'worktrees')
  for (const name of execFileSync('ls', [admin], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)) {
    utimesSync(join(admin, name, 'HEAD'), OLD, OLD)
  }
}

function stub(dir, fixture) {
  const path = join(dir, 'orca-stub.mjs')
  writeFileSync(path, STUB)
  chmodSync(path, 0o755)
  const fixtureFile = join(dir, `fixture-${Date.now()}.json`)
  const calls = join(dir, `calls-${Date.now()}.txt`)
  writeFileSync(calls, '')
  writeFileSync(fixtureFile, JSON.stringify({ calls, ...fixture }))
  return { path, fixtureFile, calls }
}

function sweep(dir, orca, args) {
  const out = execFileSync(
    'node',
    [
      SCRIPT,
      '--json',
      '--apply',
      '--attic',
      join(dir, 'attic'),
      '--log',
      join(dir, 'sweep.log'),
      ...args
    ],
    {
      env: {
        ...process.env,
        ORCA_PLUS_SWEEP_ORCA: orca.path,
        ORCA_PLUS_SWEEP_ROLLBACK_HOME: join(dir, 'home'),
        SWEEP_STUB_FIXTURE: orca.fixtureFile
      },
      encoding: 'utf8',
      timeout: 120_000
    }
  )
  return JSON.parse(out)
}

const row = (id, path, extra = {}) => ({ id, path, hostId: 'local', repoId: 'r1', ...extra })
const psRow = (id, path, extra = {}) => ({ worktreeId: id, path, hostId: 'local', ...extra })

test('the night: what goes, what stays and why, on a real repo', async () => {
  const { dir, main, add } = scratch()
  const done = add('done')
  git(main, 'config', 'branch.done.pushRemote', 'old-fork')
  write(join(done, 'build', 'customer-export.csv'), 'ann,1\n')
  write(join(done, 'state', 'run.json'), '{"step":3}\n')
  write(join(done, 'state', 'node_modules', 'dep', 'index.js'), 'cache\n')
  const hidden = add('hidden')
  git(hidden, 'update-index', '--assume-unchanged', 'build/keep.txt')
  write(join(hidden, 'build', 'keep.txt'), 'edited, and git status says nothing\n')
  const outer = add('outer')
  const inner = add('inner', join(outer, '.claude', 'worktrees', 'inner'))
  const work = add('work')
  write(join(work, 'feature.txt'), 'new\n')
  git(work, 'add', '.')
  git(work, 'commit', '-q', '-m', 'acme: work that never reached main')
  const local = add('same-tree')
  git(local, 'commit', '-q', '--allow-empty', '-m', 'This commit exists only in the worktree')
  const tab = add('tab')
  const shell = add('shell')
  const known = add('known')
  ageWorktrees(main)
  const orca = stub(dir, {
    main,
    repos: [
      { id: 'r1', path: main, kind: 'git' },
      // A git project registered on a folder inside acme, and a folder project: neither brings acme twice.
      { id: 'r2', path: join(main, 'docs'), kind: 'git' },
      { id: 'r3', path: join(main, 'docs'), kind: 'folder' }
    ],
    list: [
      row('id-main', main, { isMainWorktree: true }),
      row('id-tab', tab),
      row('id-known', known)
    ],
    ps: [
      psRow('id-main', main),
      psRow('id-tab', tab, { hasHostSidebarActivity: true }),
      // The same id and path on an SSH host, idle: it must not clear the local row's open tab.
      psRow('id-tab', tab, { hostId: 'ssh:box' }),
      psRow('id-known', known)
    ]
  })
  const sleeper = spawn('sleep', ['60'], { cwd: shell, stdio: 'ignore' })
  try {
    await new Promise((resolve) => setTimeout(resolve, 300))
    const result = sweep(dir, orca, ['--report-dir', join(dir, 'reports')])
    const byName = new Map(result.rows.map((r) => [r.path, r]))
    assert.equal(
      result.rows.length,
      byName.size,
      'every worktree once, however many projects name acme'
    )
    const reasons = (path) => byName.get(path)?.reasons ?? ['no row']
    const removed = result.results
      .filter((r) => r.result.ok)
      .map((r) => r.path)
      .sort()
    assert.deepEqual(removed, [done, inner, known].sort())
    assert.match(reasons(hidden)[0], /hidden from git status/)
    assert.equal(reasons(outer)[0], 'holds another checkout: .claude/worktrees/inner')
    assert.equal(reasons(local)[0], 'has work not in the base branch')
    assert.equal(reasons(work)[0], 'has work not in the base branch')
    assert.equal(reasons(tab)[0], 'a tab is open in it in Orca')
    assert.match(reasons(shell)[0], /^a process works in it: sleep/)
    // The removed worktree's ignored files: the export git listed under `build/`, run state, no cache.
    const doneResult = result.results.find((r) => r.path === done).result
    const listing = execFileSync('tar', ['-tzf', doneResult.copy], { encoding: 'utf8' })
    assert.match(listing, /^build\/customer-export\.csv$/m)
    assert.match(listing, /^state\/run\.json$/m)
    assert.doesNotMatch(listing, /node_modules/)
    // Its tip is kept, its branch gone; the Orca-known one went through `orca worktree rm`.
    assert.equal(git(main, 'rev-parse', doneResult.backup), git(main, 'rev-parse', 'main'))
    assert.equal(git(main, 'branch', '--list', 'done'), '')
    // Its config goes with it, so a later `done` does not push to the old fork (Codex P2 24.11).
    assert.doesNotMatch(git(main, 'config', '--list', '--local'), /^branch\.done\./m)
    assert.match(readFileSync(orca.calls, 'utf8'), /^worktree rm --worktree id:id-known$/m)
    assert.ok(existsSync(join(dir, 'reports')))
    const log = readFileSync(join(dir, 'sweep.log'), 'utf8')
    assert.match(log, /"event":"run".*"readTo":\d+/)
  } finally {
    sleeper.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a commit landing while the sweep copies keeps the worktree and its branch (Codex P1 24.11)', () => {
  const { dir, main, add } = scratch()
  const race = add('race')
  const stranger = add('stranger')
  ageWorktrees(main)
  const orca = stub(dir, {
    main,
    repos: [{ id: 'r1', path: main, kind: 'git' }],
    list: [row('id-main', main, { isMainWorktree: true }), row('id-race', race)],
    ps: [psRow('id-main', main), psRow('id-race', race)],
    // The second `worktree ps` is the check right before removal: an agent commits just then.
    hooks: {
      'ps:2': `git -C ${JSON.stringify(race)} commit -q --allow-empty -m "acme: a late commit"`
    }
  })
  try {
    const result = sweep(dir, orca, ['--worktree', race, '--worktree', stranger, '--closed-chat'])
    const raced = result.results.find((r) => r.path === race).result
    assert.equal(raced.ok, false)
    assert.equal(raced.err, 'HEAD moved since the check')
    assert.ok(existsSync(race))
    assert.notEqual(git(main, 'rev-parse', 'race'), git(main, 'rev-parse', 'main'))
    assert.equal(
      git(main, 'for-each-ref', 'refs/orca-plus-sweep'),
      '',
      'no backup of a removal that did not happen'
    )
    // A chat close only takes a worktree Orca itself lists.
    assert.deepEqual(result.rows.find((r) => r.path === stranger).reasons, [
      'Orca does not know it'
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a late merge permits removal only for the same inactive checkout that was closed', () => {
  const { dir, main, add } = scratch()
  try {
    const work = add('late')
    git(work, 'commit', '-q', '--allow-empty', '-m', 'feature')
    const fixture = {
      main,
      repos: [{ id: 'r1', path: main, kind: 'git' }],
      list: [row('id-main', main, { isMainWorktree: true }), row('id-late', work)],
      ps: [psRow('id-main', main), psRow('id-late', work)]
    }
    const orca = stub(dir, fixture)
    const target = ['--worktree', work, '--closed-chat', '--closed-id', 'id-late']
    const first = sweep(dir, orca, target)
    assert.deepEqual(first.rows[0].reasons, ['has work not in the base branch'])
    const key = first.rows[0].retryKey
    assert.match(key, /^[0-9a-f]{64}$/)
    git(main, 'merge', '--ff-only', 'late')
    const changed = stub(dir, {
      ...fixture,
      list: [fixture.list[0], row('id-late', work, { lastActivityAt: 123 })]
    })
    assert.equal(sweep(dir, changed, [...target, '--after-merge', key]).results.length, 0)
    assert.ok(existsSync(work))
    const accepted = sweep(dir, orca, [...target, '--after-merge', key])
    assert.ok(accepted.results[0].result.backup)
    assert.equal(existsSync(work), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Every time stamp git's idle check and the changed files carry, set `days` back. */
function age(main, worktree, days, files = []) {
  const at = new Date(Date.now() - days * 86_400_000)
  const admin = join(main, '.git', 'worktrees', basename(worktree))
  const reflog = join(admin, 'logs', 'HEAD')
  const stamp = String(Math.floor(at.getTime() / 1000))
  writeFileSync(reflog, readFileSync(reflog, 'utf8').replaceAll(/> \d+ /g, `> ${stamp} `))
  utimesSync(join(admin, 'HEAD'), at, at)
  for (const file of files) {
    lutimesSync(join(worktree, file), at, at)
  }
  // A deletion is timed by the folder it left.
  utimesSync(worktree, at, at)
}

/** A worktree with every kind of uncommitted change. */
function dirty(wt) {
  write(join(wt, 'docs', 'index.md'), '# Acme\r\nedited, no newline')
  write(join(wt, 'staged.txt'), 'staged version\n')
  git(wt, 'add', 'staged.txt')
  write(join(wt, 'staged.txt'), 'later edit\n')
  rmSync(join(wt, 'build', 'keep.txt'))
  write(join(wt, 'new dir', 'blob.bin'), Buffer.from([0, 255, 13, 10, 7]))
  write(join(wt, 'new dir', '__pycache__', 'a.pyc'), 'cache')
  write(join(wt, 'new dir', 'export.csv'), 'ignored,1\n')
  write(join(wt, '.env'), 'KEY=not-for-git\n')
  symlinkSync('/nowhere/at/all', join(wt, 'link'))
  return [
    'docs/index.md',
    'docs',
    'staged.txt',
    'build',
    'new dir/blob.bin',
    'new dir',
    '.env',
    'link'
  ]
}

function staleScratch() {
  const s = scratch()
  const venv = join(s.dir, 'venv')
  write(join(venv, 'keep'), 'the shared venv\n')
  write(join(s.main, '.gitignore'), '*.csv\nstate/\n.claude/worktrees/\n.venv/\n')
  git(s.main, 'commit', '-q', '-am', 'acme: ignore the venv folder')
  const run = (paths, extra = {}) => {
    const rows = paths.map((path, i) => row(`id-${i}`, path))
    const orca = stub(s.dir, {
      main: s.main,
      repos: [{ id: 'r1', path: s.main, kind: 'git' }],
      list: [row('id-main', s.main, { isMainWorktree: true }), ...rows],
      ps: [psRow('id-main', s.main), ...paths.map((path, i) => psRow(`id-${i}`, path))],
      ...extra
    })
    return sweep(s.dir, orca, [])
  }
  return { ...s, venv, run }
}

test('a .venv link does not keep a merged worktree, and its target stays', () => {
  const { dir, main, add, venv, run } = staleScratch()
  try {
    const wt = add('linked')
    symlinkSync(venv, join(wt, '.venv'))
    ageWorktrees(main)
    const result = run([wt])
    assert.equal(result.results[0]?.result.ok, true, JSON.stringify(result.rows[0].reasons))
    assert.equal(existsSync(wt), false)
    assert.equal(readFileSync(join(venv, 'keep'), 'utf8'), 'the shared venv\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stale: uncommitted files are saved and come back byte for byte; a fresh one stays', () => {
  const { dir, main, add, venv, run } = staleScratch()
  try {
    const old = add('old')
    const oldFiles = dirty(old)
    symlinkSync(venv, join(old, '.venv'))
    age(main, old, 8, oldFiles)
    const fresh = add('fresh')
    age(main, fresh, 1, dirty(fresh))
    const edited = add('edited')
    dirty(edited)
    age(main, edited, 8)
    const result = run([old, fresh, edited])
    const reasons = (path) => result.rows.find((r) => r.path === path).reasons
    assert.match(reasons(fresh)[0], /uncommitted/)
    assert.match(reasons(edited)[0], /uncommitted/, 'its files changed today')
    const done = result.results.find((r) => r.path === old)?.result
    assert.equal(done?.ok, true, JSON.stringify([reasons(old), done]))
    assert.equal(existsSync(old), false)
    assert.match(done.backup, /\/old-[0-9a-f]{12}-uncommitted$/)
    assert.match(done.restore, /worktree add <dir> refs\/orca-plus-sweep\//)
    assert.equal(readFileSync(join(venv, 'keep'), 'utf8'), 'the shared venv\n')
    assert.doesNotMatch(git(main, 'ls-tree', '-r', '--name-only', done.backup), /\.env|pycache/)
    assert.equal(git(main, 'show', `${done.backup}^2:staged.txt`), 'staged version')

    const back = join(dir, 'back')
    git(main, 'worktree', 'add', '-q', back, done.backup)
    git(back, 'reset', '-q', 'HEAD^1')
    execFileSync('tar', ['-xzf', done.copy, '-C', back])
    for (const file of [
      'docs/index.md',
      'staged.txt',
      'new dir/blob.bin',
      'new dir/export.csv',
      '.env'
    ]) {
      assert.deepEqual(readFileSync(join(back, file)), readFileSync(join(fresh, file)), file)
    }
    assert.equal(existsSync(join(back, 'build', 'keep.txt')), false)
    assert.equal(readlinkSync(join(back, 'link')), '/nowhere/at/all')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stale: a refused removal puts everything back', () => {
  const { dir, main, add, venv, run } = staleScratch()
  try {
    const wt = add('refused')
    const files = dirty(wt)
    symlinkSync(venv, join(wt, '.venv'))
    age(main, wt, 8, files)
    const before = git(wt, 'status', '--porcelain', '-uall')
    const result = run([wt], { refuse: true })
    assert.equal(result.results[0].result.step, 'remove')
    assert.equal(git(wt, 'status', '--porcelain', '-uall'), before.replace(/\n.*pycache.*$/m, ''))
    assert.equal(readFileSync(join(wt, '.env'), 'utf8'), 'KEY=not-for-git\n')
    assert.ok(lstatSync(join(wt, '.venv')).isSymbolicLink())
    assert.ok(git(main, 'for-each-ref', 'refs/orca-plus-sweep'), 'the saved commit stays')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stale: unlanded commits go, the branch stays; a detached HEAD gets a backup ref', () => {
  const { dir, main, add, run } = staleScratch()
  try {
    const work = add('unpushed')
    git(work, 'commit', '-q', '--allow-empty', '-m', 'acme: never pushed')
    const loose = add('loose')
    git(loose, 'checkout', '-q', '--detach')
    git(loose, 'commit', '-q', '--allow-empty', '-m', 'acme: detached work')
    const tips = [git(work, 'rev-parse', 'HEAD'), git(loose, 'rev-parse', 'HEAD')]
    age(main, work, 8)
    age(main, loose, 8)
    const result = run([work, loose])
    assert.equal(result.results.filter((r) => r.result.ok).length, 2, JSON.stringify(result.rows))
    assert.equal(git(main, 'rev-parse', 'unpushed'), tips[0])
    const detached = result.results.find((r) => r.path === loose).result
    assert.equal(git(main, 'rev-parse', detached.backup), tips[1])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a full run expires copies and refs after 30 days, saved uncommitted work after 90', () => {
  const { dir, main } = scratch()
  try {
    const day = (ago) => {
      const d = new Date(Date.now() - ago * 86_400_000)
      return d.toISOString().slice(0, 10).replaceAll('-', '')
    }
    const plain = 'acme--wt-aaaaaaaaaaaa-0123abcd.tar.gz'
    const saved = 'acme--wt-aaaaaaaaaaaa-0123abcd-uncommitted.tar.gz'
    for (const ago of [40, 100]) {
      write(join(dir, 'attic', day(ago), plain), 'x')
      write(join(dir, 'attic', day(ago), saved), 'x')
      for (const suffix of ['', '-uncommitted']) {
        git(main, 'update-ref', `refs/orca-plus-sweep/${day(ago)}/wt-aaaaaaaaaaaa${suffix}`, 'main')
      }
    }
    const orca = stub(dir, {
      main,
      repos: [{ id: 'r1', path: main, kind: 'git' }],
      list: [row('id-main', main, { isMainWorktree: true })],
      ps: [psRow('id-main', main)]
    })
    sweep(dir, orca, [])
    assert.deepEqual(
      git(main, 'for-each-ref', '--format=%(refname)', 'refs/orca-plus-sweep'),
      `refs/orca-plus-sweep/${day(40)}/wt-aaaaaaaaaaaa-uncommitted`
    )
    assert.equal(existsSync(join(dir, 'attic', day(40), saved)), true)
    assert.equal(existsSync(join(dir, 'attic', day(40), plain)), false)
    assert.equal(existsSync(join(dir, 'attic', day(100))), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
