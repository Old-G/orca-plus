import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HostedReviewInfo } from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { getWorkspaceCleanupMergeReasons } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  invalidateHostedReviewBranchCache,
  peekHostedReviewBranchCache,
  readHostedReviewBranchCache
} from '../../source-control/hosted-review-branch-cache'
import {
  createWorkspaceCleanupRepoRefs,
  readWorkspaceCleanupMergeEvidence
} from './workspace-cleanup-merge-evidence'
import {
  readCachedGitLabMergedReview,
  type CachedBranchReview
} from './workspace-cleanup-gitlab-review'

const tempDirs: string[] = []
const HEAD = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

function commit(cwd: string, file: string): string {
  writeFileSync(join(cwd, file), `${file}\n`)
  git(cwd, ['add', file])
  git(cwd, ['commit', '-m', file])
  return git(cwd, ['rev-parse', 'HEAD'])
}

/** A feature worktree whose MR was squash-merged on the server: main never gains its commit. */
function createSquashMergedWorktree(): { repo: Repo; worktree: Worktree; headOid: string } {
  const root = mkdtempSync(join(tmpdir(), 'orca-cleanup-gitlab-mr-'))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt-feature')
  // Git 2.25 baseline: no `git init -b`.
  execFileSync('git', ['init', repoPath], { encoding: 'utf8' })
  git(repoPath, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
  commit(repoPath, 'README.md')
  git(repoPath, ['worktree', 'add', '-b', 'feat/gitlab-mr', worktreePath, 'main'])
  const headOid = commit(worktreePath, 'feature.txt')
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 0
  }
  const worktree: Worktree = {
    id: `repo-1::${worktreePath}`,
    repoId: 'repo-1',
    path: worktreePath,
    head: headOid,
    branch: 'refs/heads/feat/gitlab-mr',
    isBare: false,
    isMainWorktree: false,
    displayName: 'feat/gitlab-mr',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedGitLabMR: 42,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
  return { repo, worktree, headOid }
}

function makeMR(overrides: Partial<HostedReviewInfo> = {}): HostedReviewInfo {
  return {
    provider: 'gitlab',
    number: 42,
    title: 'Feature MR',
    state: 'merged',
    url: 'https://gitlab.example.com/acme/app/-/merge_requests/42',
    status: 'success',
    updatedAt: '',
    mergeable: 'UNKNOWN',
    ...overrides
  }
}

/** Puts an answer in the host's branch cache the way a sidebar refresh would. */
async function cacheHostReview(
  repo: Repo,
  branch: string,
  review: HostedReviewInfo | null,
  linkedGitLabMR: number | null = null
): Promise<void> {
  await readHostedReviewBranchCache(
    {
      repoPath: repo.path,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      branch,
      linkedGitLabMR
    },
    { headOid: null, force: true },
    async () => review
  )
}

function peekOf(entries: CachedBranchReview[]) {
  return () => entries
}

const repoStub = { path: '/Users/me/app', connectionId: null }

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    invalidateHostedReviewBranchCache(join(dir, 'repo'), LOCAL_EXECUTION_HOST_ID)
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('workspace cleanup GitLab merged MR evidence', () => {
  it('counts a squash-merged MR whose head is the worktree HEAD as merged', async () => {
    const { repo, worktree, headOid } = createSquashMergedWorktree()
    await cacheHostReview(repo, 'feat/gitlab-mr', makeMR({ headSha: headOid }), 42)
    const evidence = await readWorkspaceCleanupMergeEvidence(
      worktree,
      repo,
      {},
      createWorkspaceCleanupRepoRefs(repo)
    )
    expect(evidence?.headInDefaultBranch).toBe(false)
    expect(evidence?.mergedReview).toEqual({ number: 42, provider: 'gitlab', containsHead: true })
    expect(getWorkspaceCleanupMergeReasons(evidence)).toEqual(['merged'])
  })

  it('keeps a worktree whose HEAD has commits after the merged MR head', async () => {
    const { repo, worktree, headOid } = createSquashMergedWorktree()
    await cacheHostReview(repo, 'feat/gitlab-mr', makeMR({ headSha: headOid }), 42)
    commit(worktree.path, 'after-merge.txt')
    const evidence = await readWorkspaceCleanupMergeEvidence(
      worktree,
      repo,
      {},
      createWorkspaceCleanupRepoRefs(repo)
    )
    expect(evidence?.mergedReview?.containsHead).toBe(false)
    expect(getWorkspaceCleanupMergeReasons(evidence)).toEqual([])
  })

  it('keeps a worktree whose MR is still opened', async () => {
    const { repo, worktree, headOid } = createSquashMergedWorktree()
    await cacheHostReview(repo, 'feat/gitlab-mr', makeMR({ state: 'open', headSha: headOid }), 42)
    const evidence = await readWorkspaceCleanupMergeEvidence(
      worktree,
      repo,
      {},
      createWorkspaceCleanupRepoRefs(repo)
    )
    expect(evidence?.mergedReview).toBeUndefined()
    expect(getWorkspaceCleanupMergeReasons(evidence)).toEqual([])
  })

  it('keeps a worktree when no MR answer is cached', async () => {
    const { repo, worktree } = createSquashMergedWorktree()
    const evidence = await readWorkspaceCleanupMergeEvidence(
      worktree,
      repo,
      {},
      createWorkspaceCleanupRepoRefs(repo)
    )
    expect(evidence?.mergedReview).toBeUndefined()
    expect(getWorkspaceCleanupMergeReasons(evidence)).toEqual([])
  })

  it('uses a branch-discovered MR for an unlinked worktree only when the cache already knows it', async () => {
    const { repo, worktree, headOid } = createSquashMergedWorktree()
    const unlinked = { ...worktree, linkedGitLabMR: null }
    await cacheHostReview(
      repo,
      'feat/gitlab-mr',
      makeMR({ headSha: OTHER, confirmedContainedHeadOid: headOid })
    )
    const evidence = await readWorkspaceCleanupMergeEvidence(
      unlinked,
      repo,
      {},
      createWorkspaceCleanupRepoRefs(repo)
    )
    expect(evidence?.mergedReview).toEqual({ number: 42, provider: 'gitlab', containsHead: true })
    expect(getWorkspaceCleanupMergeReasons(evidence)).toEqual(['merged'])
  })

  it('ignores a cached MR other than the linked one, and other providers', () => {
    const linked = { branch: 'refs/heads/feat/x', linkedGitLabMR: 7 }
    expect(
      readCachedGitLabMergedReview(
        linked,
        repoStub,
        HEAD,
        peekOf([
          { review: makeMR({ headSha: HEAD }), fetchedAt: 1, linkedGitLabMR: 42 },
          { review: makeMR({ headSha: HEAD }), fetchedAt: 2, linkedGitLabMR: 7 }
        ])
      )
    ).toBeUndefined()
    expect(
      readCachedGitLabMergedReview(
        { branch: 'refs/heads/feat/x', linkedGitLabMR: null },
        repoStub,
        HEAD,
        peekOf([
          {
            review: makeMR({ provider: 'bitbucket', headSha: HEAD }),
            fetchedAt: 1,
            linkedGitLabMR: null
          }
        ])
      )
    ).toBeUndefined()
  })

  it('lets the newest cached answer win when the branch was reused for a newer open MR', () => {
    expect(
      readCachedGitLabMergedReview(
        { branch: 'refs/heads/feat/x', linkedGitLabMR: null },
        repoStub,
        HEAD,
        peekOf([
          { review: makeMR({ headSha: HEAD }), fetchedAt: 1, linkedGitLabMR: null },
          {
            review: makeMR({ number: 43, state: 'open', headSha: HEAD }),
            fetchedAt: 2,
            linkedGitLabMR: null
          }
        ])
      )
    ).toBeUndefined()
  })

  it('lets a newer empty answer supersede a cached merge', async () => {
    const { repo, worktree, headOid } = createSquashMergedWorktree()
    const unlinked = { ...worktree, linkedGitLabMR: null }
    await cacheHostReview(repo, 'feat/gitlab-mr', makeMR({ headSha: headOid }))
    expect(readCachedGitLabMergedReview(unlinked, repo, headOid)?.containsHead).toBe(true)
    expect(
      readCachedGitLabMergedReview(
        unlinked,
        repo,
        headOid,
        peekOf([
          { review: makeMR({ headSha: headOid }), fetchedAt: 1, linkedGitLabMR: null },
          { review: null, fetchedAt: 2, linkedGitLabMR: null }
        ])
      )
    ).toBeUndefined()
  })

  it('does not treat a once-linked MR as branch discovery after the link is removed', async () => {
    const { repo, worktree, headOid } = createSquashMergedWorktree()
    await cacheHostReview(repo, 'feat/gitlab-mr', makeMR({ headSha: headOid }), 42)
    expect(
      readCachedGitLabMergedReview({ ...worktree, linkedGitLabMR: null }, repo, headOid)
    ).toBeUndefined()
    expect(readCachedGitLabMergedReview(worktree, repo, headOid)?.containsHead).toBe(true)
  })

  it('peeks only the exact branch, never a branch that shares its prefix', async () => {
    const { repo } = createSquashMergedWorktree()
    await cacheHostReview(repo, 'feat/gitlab-mr-2', makeMR({ headSha: HEAD }))
    expect(
      peekHostedReviewBranchCache(repo.path, LOCAL_EXECUTION_HOST_ID, 'feat/gitlab-mr')
    ).toEqual([])
  })
})
