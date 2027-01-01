// Custom build (worktree-sweep): scripts/orca-plus-worktree-sweep.mjs end to end on a scratch repo, with a
// stub `orca` (ORCA_PLUS_SWEEP_ORCA) that answers from a fixture. Run:
//   node --test scripts/orca-plus-worktree-sweep.e2e.test.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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

/** The tables of Orca+'s pulse database the sweep reads, with `sql` filling them. */
function pulse(dir, sql = '') {
  const file = join(dir, 'pulse.db')
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (session_id TEXT, worktree_id TEXT);
    CREATE TABLE IF NOT EXISTS waitings (agent_session_id TEXT, worktree_id TEXT, status TEXT);
    CREATE TABLE IF NOT EXISTS drafts (payload TEXT, status TEXT);
    CREATE TABLE IF NOT EXISTS journal (kind TEXT, status TEXT, needs TEXT, session_id TEXT, ref_id TEXT);
    CREATE TABLE IF NOT EXISTS works (card TEXT, state TEXT, gone_at INTEGER);
    ${sql}`)
  db.close()
  if (!existsSync(join(dir, 'agent-session-domain.db'))) {
    sessions(dir)
  }
  return file
}

/** The app's session database beside the pulse one, with the chats in `tabs` (worktree path) open. */
function sessions(dir, tabs = []) {
  const db = new DatabaseSync(join(dir, 'agent-session-domain.db'))
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_session_tabs (tab_id TEXT, session_id TEXT);
    CREATE TABLE IF NOT EXISTS agent_session_records (session_id TEXT, record_json TEXT);`)
  for (const [i, path] of tabs.entries()) {
    const record = JSON.stringify({ location: { workspaceId: `r1::${path}` } })
    db.prepare('INSERT INTO agent_session_tabs VALUES (?, ?)').run(`t${i}`, `tab-${i}`)
    db.prepare('INSERT INTO agent_session_records VALUES (?, ?)').run(`tab-${i}`, record)
  }
  db.close()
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
      '--pulse-db',
      existsSync(join(dir, 'pulse.db')) ? join(dir, 'pulse.db') : pulse(dir),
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

/** Git's activity stamps of one worktree set `days` back. */
function age(main, worktree, days) {
  const at = new Date(Date.now() - days * 86_400_000)
  const admin = join(main, '.git', 'worktrees', basename(worktree))
  const reflog = join(admin, 'logs', 'HEAD')
  const stamp = String(Math.floor(at.getTime() / 1000))
  writeFileSync(reflog, readFileSync(reflog, 'utf8').replaceAll(/> \d+ /g, `> ${stamp} `))
  utimesSync(join(admin, 'HEAD'), at, at)
}

/** A repo ignoring `.venv` by name, so a link of that name is ignored too. */
function linkScratch() {
  const s = scratch()
  const shared = join(s.dir, 'shared-venv')
  write(join(shared, 'keep'), 'the shared venv\n')
  write(join(s.main, '.gitignore'), '*.csv\nstate/\n.claude/worktrees/\n.venv\n')
  git(s.main, 'commit', '-q', '-am', 'acme: ignore the venv')
  const run = (paths, { list = {}, extra = {}, args = [] } = {}) => {
    const orca = stub(s.dir, {
      main: s.main,
      repos: [{ id: 'r1', path: s.main, kind: 'git' }],
      list: [
        row('id-main', s.main, { isMainWorktree: true }),
        ...paths.map((path) => row(`id-${basename(path)}`, path, list[basename(path)]))
      ],
      ps: [psRow('id-main', s.main), ...paths.map((p) => psRow(`id-${basename(p)}`, p))],
      ...extra
    })
    return sweep(s.dir, orca, args)
  }
  const reasons = (result, path) => result.rows.find((r) => r.path === path).reasons
  return { ...s, shared, run, reasons }
}

test('an ignored .venv link goes with a merged worktree, and its target stays', () => {
  const { dir, main, add, shared, run, reasons } = linkScratch()
  try {
    const linked = add('linked')
    symlinkSync(shared, join(linked, '.venv'))
    ageWorktrees(main)
    const result = run([linked])
    assert.equal(existsSync(linked), false, JSON.stringify(reasons(result, linked)))
    assert.equal(readFileSync(join(shared, 'keep'), 'utf8'), 'the shared venv\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('idle 8 days: unlanded commits stay by default; asked with --stale-days they go, the branch stays', () => {
  const { dir, main, add, run, reasons } = linkScratch()
  try {
    const work = add('unpushed')
    git(work, 'commit', '-q', '--allow-empty', '-m', 'acme: never pushed')
    const loose = add('loose')
    git(loose, 'checkout', '-q', '--detach')
    git(loose, 'commit', '-q', '--allow-empty', '-m', 'acme: detached work')
    const tip = git(work, 'rev-parse', 'HEAD')
    age(main, work, 8)
    age(main, loose, 8)
    assert.deepEqual(reasons(run([work]), work), ['has work not in the base branch'])
    const result = run([work, loose], { args: ['--stale-days', '7'] })
    assert.equal(existsSync(work), false, JSON.stringify(reasons(result, work)))
    assert.equal(git(main, 'rev-parse', 'unpushed'), tip)
    assert.deepEqual(reasons(result, loose), ['has work not in the base branch'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('any failed removal keeps the backup ref and the copy, and names them', () => {
  const { dir, main, add, run } = linkScratch()
  try {
    const whole = add('whole')
    write(join(whole, 'state', 'run.json'), '{}\n')
    ageWorktrees(main)
    const result = run([whole], { extra: { refuse: true } }).results[0].result
    assert.equal(result.step, 'remove')
    assert.ok(existsSync(result.copy))
    assert.ok(git(main, 'rev-parse', result.backup))
    assert.match(result.err, /kept: refs\/orca-plus-sweep/)
    assert.match(readFileSync(join(dir, 'sweep.log'), 'utf8'), /"event":"failed".*"backup":/)
    assert.equal(readdirSync(join(dir, 'attic')).length > 0, true)
    // The job is hourly: a worktree Orca keeps refusing must not add a copy every hour.
    const copies = readdirSync(dirname(result.copy)).length
    const again = run([whole], { extra: { refuse: true } }).results[0].result
    assert.match(again.err, /tried today/)
    assert.equal(readdirSync(dirname(result.copy)).length, copies)
    assert.ok(existsSync(whole))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the anchor and the members of a multi-checkout Task Folder stay', () => {
  const { dir, main, add, run, reasons } = linkScratch()
  try {
    const anchor = add('anchor')
    const member = add('member')
    const alone = add('alone')
    ageWorktrees(main)
    const members = [
      { checkoutPath: anchor, sourcePath: main },
      { checkoutPath: member, sourcePath: join(dir, 'other-repo') }
    ]
    const result = run([anchor, member, alone], {
      list: { anchor: { taskFolderMembers: members } }
    })
    for (const kept of [anchor, member]) {
      assert.deepEqual(reasons(result, kept), ['part of a multi-checkout Task Folder'], kept)
    }
    assert.equal(existsSync(alone), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a chat that still waits keeps its worktree, merged or not; an unread database keeps all', () => {
  const { dir, main, add, run, reasons } = linkScratch()
  try {
    const names = [
      'waits',
      'drafted',
      'asked',
      'undelivered',
      'planned',
      'answered',
      'unsent',
      'asleep',
      'approving'
    ]
    const paths = names.map((name) => add(name))
    const [waits, drafted, asked, undelivered, planned, answered, unsent, asleep, approving] =
      paths
    ageWorktrees(main)
    const ids = paths.map((path, i) => `('s-${names[i]}', 'r1::${path}')`).join(',')
    pulse(
      dir,
      `INSERT INTO sessions VALUES ${ids};
       INSERT INTO waitings VALUES (NULL, 'r1::${waits}', 'open'), ('s-answered', NULL, 'resolved');
       INSERT INTO drafts VALUES ('{"agentSessionId":"s-drafted"}', 'pending'), ('not json', 'pending');
       INSERT INTO journal VALUES ('chat.report', 'open', 'owner:decide', 's-asked', NULL),
         ('chat.report', 'open', 'owner:approve', 's-approving', NULL),
         ('chat.report', 'done', 'owner:decide', 's-answered', NULL),
         ('chat.report-delivery', 'open', 'nobody', 's-lead', 's-undelivered'),
         ('chat.report', 'open', 'owner:reply', 's-unsent', NULL);
       INSERT INTO works VALUES ('{"chats":["s-planned"]}', 'going', NULL),
         ('{"chats":["s-answered"]}', 'done', NULL);`
    )
    sessions(dir, [asleep])
    const result = run(paths)
    assert.deepEqual(reasons(result, unsent), ['its chat has an open question to the owner'])
    assert.deepEqual(reasons(result, asleep), ['its chat has a tab still open'])
    assert.deepEqual(reasons(result, waits), ['its chat has an open waiting'])
    assert.deepEqual(reasons(result, drafted), ['its chat has a draft or approval pending'])
    assert.deepEqual(reasons(result, asked), ['its chat has an open question to the owner'])
    assert.deepEqual(reasons(result, approving), ['its chat has an open question to the owner'])
    assert.deepEqual(reasons(result, undelivered), ['its chat has a report not yet delivered'])
    assert.deepEqual(reasons(result, planned), ['its chat has an unfinished plan'])
    assert.equal(existsSync(answered), false)

    const unread = run([waits, drafted], { args: ['--pulse-db', join(dir, 'missing.db')] })
    assert.deepEqual(reasons(unread, drafted), ['pulse or session database unread'])
    assert.equal(existsSync(drafted), true)
    rmSync(join(dir, 'agent-session-domain.db'))
    write(join(dir, 'agent-session-domain.db'), 'not a database\n'.repeat(100))
    assert.deepEqual(reasons(run([drafted]), drafted), ['pulse or session database unread'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
