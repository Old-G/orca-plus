import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { branchCheckedOutIn } from './outgoing-push-branch'

let root = ''

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-push-branch-'))
  const git = join(root, 'repo', '.git')
  mkdirSync(join(git, 'worktrees', 'wt'), { recursive: true })
  mkdirSync(join(root, 'repo', 'src'))
  mkdirSync(join(root, 'wt', 'src'), { recursive: true })
  mkdirSync(join(root, 'detached', '.git'), { recursive: true })
  writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/custom\n')
  writeFileSync(join(git, 'worktrees', 'wt', 'HEAD'), 'ref: refs/heads/me/feature\n')
  writeFileSync(join(root, 'wt', '.git'), `gitdir: ${join(git, 'worktrees', 'wt')}\n`)
  writeFileSync(
    join(root, 'detached', '.git', 'HEAD'),
    '1f0c3a5e7b9d2c4f6a8b0c1d2e3f4a5b6c7d8e9f\n'
  )
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('the branch a push sends', () => {
  it('is the one checked out in the folder, a worktree or a folder inside', () => {
    expect(branchCheckedOutIn(join(root, 'repo'), null)).toBe('custom')
    expect(branchCheckedOutIn(join(root, 'wt', 'src'), null)).toBe('me/feature')
    expect(branchCheckedOutIn(join(root, 'repo'), join(root, 'wt'))).toBe('me/feature')
    expect(branchCheckedOutIn(join(root, 'repo', 'src'), '../../wt')).toBe('me/feature')
  })

  it('is unknown for a detached HEAD, a missing folder and no folder at all', () => {
    expect(branchCheckedOutIn(join(root, 'detached'), null)).toBeNull()
    expect(branchCheckedOutIn(join(root, 'gone', 'away'), null)).toBeNull()
    expect(branchCheckedOutIn(null, null)).toBeNull()
    expect(branchCheckedOutIn(null, 'wt')).toBeNull()
  })
})
