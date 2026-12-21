import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hqCommitsOnOpenMr } from './hq-commits-open-mr'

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
const commit = (name: string): string => {
  writeFileSync(join(repo, name), name)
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

// Codex-fix-skip (owner 20.12): Fixer fixes open MRs only; what reached the default branch is the fixing chat's.
describe('hqCommitsOnOpenMr', () => {
  it('true only for a commit on a pushed branch with an open review at the provider', async () => {
    const landed = commit('a')
    git(repo, 'push', '-q', 'origin', 'main')
    git(repo, 'remote', 'set-head', 'origin', 'main')
    git(repo, 'checkout', '-qb', 'feature')
    const inMr = commit('b')
    git(repo, 'push', '-q', 'origin', 'feature')
    const local = commit('c')

    const open = (heads: string[] | null) => ({
      fetch: true,
      openReview: async (_repo: string, branch: string) => (heads ? heads.includes(branch) : null)
    })

    expect(await hqCommitsOnOpenMr(repo, [landed.slice(0, 10)], open(['feature']))).toBe(false)
    expect(await hqCommitsOnOpenMr(repo, [landed, inMr], open(['feature']))).toBe(true)
    expect(await hqCommitsOnOpenMr(repo, [local], open(['feature']))).toBe(false)
    expect(await hqCommitsOnOpenMr(repo, ['deadbeef00'], open(['feature']))).toBeNull()
    expect(await hqCommitsOnOpenMr(repo, [], open(['feature']))).toBeNull()
    // Pushed before an MR was opened, or the MR closed with the branch left: no open review.
    expect(await hqCommitsOnOpenMr(repo, [inMr], open([]))).toBe(false)
    expect(await hqCommitsOnOpenMr(repo, [inMr], open(null))).toBeNull()

    git(repo, 'checkout', '-q', 'main')
    git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature')
    git(repo, 'push', '-q', 'origin', 'main')
    expect(await hqCommitsOnOpenMr(repo, [inMr], open(['feature']))).toBe(false)
  })
})
