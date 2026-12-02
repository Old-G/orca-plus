import type { HostedReviewInfo } from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceCleanupMergeEvidence } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { peekHostedReviewBranchCache } from '../../source-control/hosted-review-branch-cache'
import { getStoredRepoExecutionHostId } from '../../workspaces/execution-host/repo-execution-host'

export type CachedBranchReview = { review: HostedReviewInfo; fetchedAt: number }

export type PeekCachedBranchReviews = (
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>,
  branch: string
) => readonly CachedBranchReview[]

const peekHostCache: PeekCachedBranchReviews = (repo, branch) =>
  peekHostedReviewBranchCache(repo.path, getStoredRepoExecutionHostId(repo), branch)

/** Offline: only a GitLab MR this host already read, so a cold or stale cache misses a merge but never invents one. */
export function readCachedGitLabMergedReview(
  worktree: Pick<Worktree, 'branch' | 'linkedGitLabMR'>,
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>,
  headOid: string,
  peek: PeekCachedBranchReviews = peekHostCache
): WorkspaceCleanupMergeEvidence['mergedReview'] {
  const branch = worktree.branch.replace(/^refs\/heads\//, '')
  if (!branch) {
    return undefined
  }
  const linked = worktree.linkedGitLabMR ?? null
  // A linked MR speaks only for itself; an unlinked branch takes what branch discovery found.
  const latest = peek(repo, branch)
    .filter(({ review }) => review.provider === 'gitlab')
    .filter(({ review }) => linked === null || review.number === linked)
    .reduce<CachedBranchReview | undefined>(
      (best, entry) => (best && best.fetchedAt >= entry.fetchedAt ? best : entry),
      undefined
    )
  // The newest answer wins: a branch reused for a newer open MR is not merged.
  if (latest?.review.state !== 'merged') {
    return undefined
  }
  const head = headOid.trim().toLowerCase()
  return {
    number: latest.review.number,
    provider: 'gitlab',
    containsHead: [latest.review.headSha, latest.review.confirmedContainedHeadOid].some(
      (oid) => oid?.trim().toLowerCase() === head
    )
  }
}
