import type { HostedReviewInfo } from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceCleanupMergeEvidence } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { peekHostedReviewBranchCache } from '../../source-control/hosted-review-branch-cache'
import { getStoredRepoExecutionHostId } from '../../workspaces/execution-host/repo-execution-host'

export type CachedBranchReview = {
  review: HostedReviewInfo | null
  fetchedAt: number
  linkedGitLabMR: number | null
}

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
  // A linked MR speaks only through its own lookup; an unlinked branch only through branch discovery.
  const latest = peek(repo, branch)
    .filter((entry) => entry.linkedGitLabMR === linked)
    .reduce<CachedBranchReview | undefined>(
      (best, entry) => (best && best.fetchedAt >= entry.fetchedAt ? best : entry),
      undefined
    )
  // The newest answer wins, empty included: a branch whose MR is gone or reused for a newer open MR is not merged.
  const review = latest?.review
  if (
    review?.provider !== 'gitlab' ||
    review.state !== 'merged' ||
    (linked !== null && review.number !== linked)
  ) {
    return undefined
  }
  const head = headOid.trim().toLowerCase()
  return {
    number: review.number,
    provider: 'gitlab',
    containsHead: [review.headSha, review.confirmedContainedHeadOid].some(
      (oid) => oid?.trim().toLowerCase() === head
    )
  }
}
