import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHqFindingOpenMrCheck, hqFindingPlaces } from './hq-finding-open-mr'

let root: string
let repo: string
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Ann',
      GIT_AUTHOR_EMAIL: 'ann@acme.test',
      GIT_COMMITTER_NAME: 'Ann',
      GIT_COMMITTER_EMAIL: 'ann@acme.test'
    }
  }).trim()
const commit = (name: string, text = name): string => {
  writeFileSync(join(repo, name), text)
  git(repo, 'add', name)
  git(repo, 'commit', '-qm', name)
  return git(repo, 'rev-parse', 'HEAD')
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hq-open-mr-'))
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  git(root, 'clone', '-q', join(root, 'origin.git'), 'work')
  repo = join(root, 'work')
  git(repo, 'checkout', '-qb', 'main')
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

const checkWith = (heads: string[] | null, fetch = true) =>
  createHqFindingOpenMrCheck({
    fetch,
    openReview: async (_repo, branch) => (heads ? heads.includes(branch) : null)
  })

// Codex-fix-skip (owner 20.12, 23.12): Fixer fixes open MRs only; code that reached the default branch is the fixing chat's.
describe('createHqFindingOpenMrCheck', () => {
  let landed: string
  let inMr: string
  let commits: string[]

  beforeEach(() => {
    landed = commit('a', '1\n2\n3\n4\n5\n6\n7\n8\n9\n')
    git(repo, 'push', '-q', 'origin', 'main')
    git(repo, 'remote', 'set-head', 'origin', 'main')
    git(repo, 'checkout', '-qb', 'feature')
    inMr = commit('b')
    git(repo, 'push', '-q', 'origin', 'feature')
    commits = [landed.slice(0, 10), inMr.slice(0, 10)]
  })

  it('a section mixing main and an open MR is split by each finding', async () => {
    const check = checkWith(['feature'])
    expect(await check(repo, { body: '`a:2-3`\n\nClass: x.', commits })).toEqual({
      onMr: false,
      why: null,
      commits: [landed.slice(0, 10)],
      unlanded: [],
      main: 'origin/main'
    })
    expect(await check(repo, { body: '`b:1`', commits })).toMatchObject({ onMr: true })
    // In both, or naming no reviewed file: nobody may guess.
    expect(await check(repo, { body: '`a:2`\n\nAlso: b:1. Text', commits })).toMatchObject({
      onMr: null
    })
    expect(await check(repo, { body: '`docs/none.md:1`', commits })).toMatchObject({ onMr: null })
    expect(await check(repo, { body: '`a:2`', commits: ['deadbeef00'] })).toMatchObject({
      onMr: null
    })
    expect(await check(repo, { body: '`a:2`', commits: [] })).toMatchObject({ onMr: null })
  })

  it('one file changed on main and in the MR is told apart by its lines, removed ones too', async () => {
    const edit = commit('a', '1\n2\n3\n4\n5\n6\n7\n8\nnine\n')
    const removed = commit('a', '1\n3\n4\n5\n6\n7\n8\nnine\n')
    git(repo, 'push', '-q', 'origin', 'feature')
    const mixed = [landed, edit, removed]
    const check = checkWith(['feature'])
    expect(await check(repo, { body: '`a:8`', commits: mixed })).toMatchObject({ onMr: true })
    expect(await check(repo, { body: '`a:1`', commits: mixed })).toMatchObject({ onMr: true })
    expect(await check(repo, { body: '`a:6`', commits: mixed })).toMatchObject({ onMr: false })
  })

  it('a commit rebased after the review is still in the open MR', async () => {
    git(repo, 'checkout', '-q', 'main')
    commit('c')
    git(repo, 'push', '-q', 'origin', 'main')
    git(repo, 'checkout', '-q', 'feature')
    git(repo, 'rebase', '-q', 'main')
    git(repo, 'push', '-qf', 'origin', 'feature')
    expect(git(repo, 'rev-parse', 'HEAD')).not.toBe(inMr)
    expect(await checkWith(['feature'])(repo, { body: '`b:1`', commits })).toMatchObject({
      onMr: true
    })
  })

  it('code of an open MR that was not reviewed never decides alone', async () => {
    commit('a', '1\n2\n3\n4\n5\n6\n7\n8\nnine\n')
    git(repo, 'push', '-q', 'origin', 'feature')
    git(repo, 'checkout', '-q', 'main')
    const own = commit('c')
    git(repo, 'merge', '-q', '--no-edit', 'feature')
    const check = checkWith(['feature'])
    const reviewed = [landed, own, git(repo, 'rev-parse', 'HEAD')]
    expect(await check(repo, { body: '`c:1`', commits: reviewed })).toMatchObject({ onMr: false })
    expect(await check(repo, { body: '`c:1`\n\nAlso: b:1. x', commits: reviewed })).toMatchObject({
      onMr: null
    })
  })

  it('another commit of the same author and second is not a rebased copy', async () => {
    const date = '2026-01-02T03:04:05Z'
    git(repo, 'checkout', '-q', 'feature')
    writeFileSync(join(repo, 'd'), 'd')
    git(repo, 'add', 'd')
    git(repo, 'commit', '-qm', 'pushed', '--date', date)
    git(repo, 'push', '-q', 'origin', 'feature')
    git(repo, 'checkout', '-q', 'main')
    writeFileSync(join(repo, 'e'), 'e')
    git(repo, 'add', 'e')
    git(repo, 'commit', '-qm', 'local', '--date', date)
    const local = git(repo, 'rev-parse', 'HEAD')
    expect(await checkWith(['feature'])(repo, { body: '`e:1`', commits: [local] })).toMatchObject({
      onMr: false
    })
  })

  it('a look-alike in the MR with another patch, or a cited file nobody finds, stays unknown', async () => {
    const date = '2026-01-02T03:04:05Z'
    const same = (name: string, text: string): string => {
      writeFileSync(join(repo, name), text)
      git(repo, 'add', name)
      git(repo, 'commit', '-qm', 'sync', '--date', date)
      return git(repo, 'rev-parse', 'HEAD')
    }
    git(repo, 'checkout', '-q', 'feature')
    same('d', 'd')
    git(repo, 'push', '-q', 'origin', 'feature')
    git(repo, 'checkout', '-q', 'main')
    const local = same('e', 'e')
    const check = checkWith(['feature'])
    expect(await check(repo, { body: '`e:1`', commits: [local] })).toMatchObject({ onMr: null })
    expect(await check(repo, { body: '`a:2`\n\nAlso: src/none.ts. x', commits })).toMatchObject({
      onMr: null
    })
  })

  it('a file the review names without its folder is found', async () => {
    git(repo, 'checkout', '-q', 'main')
    mkdirSync(join(repo, 'src'))
    commit('src/z.ts')
    const own = [commit('src/x.ts'), commit('src/y.ts')]
    git(repo, 'push', '-q', 'origin', 'main')
    const check = checkWith(['feature'])
    for (const also of ['y.ts:1', 'z.ts:1', 'z.ts']) {
      const body = `\`src/x.ts:1\`\n\nAlso: ${also}. x`
      expect(await check(repo, { body, commits: own })).toMatchObject({ onMr: false })
    }
  })

  it('one dropped answer from the provider is asked again', async () => {
    const answers = [null, true]
    const check = createHqFindingOpenMrCheck({
      fetch: true,
      openReview: async () => answers.shift() ?? null
    })
    expect(await check(repo, { body: '`b:1`', commits })).toMatchObject({ onMr: true })
  })

  it('no open review means a chat; an unread provider or remote means nobody knows', async () => {
    expect(await checkWith([])(repo, { body: '`b:1`', commits })).toMatchObject({
      onMr: false,
      unlanded: [inMr.slice(0, 10)]
    })
    expect(await checkWith(null)(repo, { body: '`b:1`', commits })).toMatchObject({ onMr: null })
    expect(await checkWith(null)(repo, { body: '`a:1`', commits })).toMatchObject({ onMr: false })
    git(repo, 'remote', 'set-url', 'origin', join(root, 'gone.git'))
    expect(await checkWith([])(repo, { body: '`a:1`', commits })).toMatchObject({
      onMr: null,
      why: 'git fetch failed'
    })
  })
})

it('reads every place a finding names', () => {
  expect(
    hqFindingPlaces(
      '`src/a.ts:12-14`\n\nClass: x. Also: `src/b.ts:9`, 40–44, docs/c.md. Then text.'
    )
  ).toEqual([
    { file: 'src/a.ts', start: 12, end: 14 },
    { file: 'src/b.ts', start: 9, end: 9 },
    { file: 'src/b.ts', start: 40, end: 44 },
    { file: 'docs/c.md', start: null, end: null }
  ])
})
