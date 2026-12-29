import { beforeEach, describe, expect, it, vi } from 'vitest'

const HEAD = 'a'.repeat(40)
const MR_HEAD = 'b'.repeat(40)

const seams = vi.hoisted(() => ({
  containment: vi.fn(async () => 'contained' as string)
}))

// Only glab/network and Git seams are faked; the lookup's own merged-MR decision runs for real.
vi.mock('../projects/gitlab-known-host-probe', () => ({
  getGlabKnownHosts: async () => ['gitlab.example']
}))
vi.mock('../projects/gitlab-project-ref-resolution', () => ({
  getProjectRef: async () => ({ host: 'gitlab.example', path: 'acme/app' }),
  glabHostnameArgs: () => [],
  glabProjectExecOptions: () => ({})
}))
vi.mock('../requests/glab-request-admission', () => ({
  acquire: async () => {},
  release: () => {}
}))
vi.mock('../../github/client/lookup/tracked-upstream-branch', () => ({
  getReviewBranchSource: async () => ({
    remoteName: 'origin',
    urls: ['https://gitlab.example/acme/app.git'],
    branchName: 'feature'
  })
}))
vi.mock('./branch-review-source', () => ({
  resolveReviewSourceProject: async () => ({
    id: 1,
    project: { host: 'gitlab.example', path: 'acme/app' }
  })
}))
vi.mock('./branch-review-discovery', () => ({
  createGitLabBranchDiscovery: () => async () => ({
    iid: 42,
    source_project_id: 1,
    target_project_id: 1,
    source_branch: 'feature'
  })
}))
vi.mock('./merged-mr-commit-membership', () => ({
  mergedMRContainsHead: seams.containment,
  forgetMergedMRCommitMembership: () => {}
}))
vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: async () => ({
    stdout: JSON.stringify({
      iid: 42,
      title: 'Feature MR',
      state: 'merged',
      web_url: 'https://gitlab.example/acme/app/-/merge_requests/42',
      updated_at: '',
      sha: MR_HEAD,
      target_branch: 'main',
      project_id: 1,
      source_project_id: 1,
      target_project_id: 1,
      source_branch: 'feature'
    })
  })
}))
vi.mock('../../source-control/repo-default-branch', () => ({
  getRepoDefaultBranchName: async () => 'main',
  getRemoteHeadBranchName: async () => 'main',
  shouldHideNonOpenReviewOnDefaultBranch: async () => false
}))

import { getMergeRequestForBranch } from './merge-request-lookup'

beforeEach(() => {
  seams.containment.mockClear()
})

describe('GitLab merged MR lookup: proved contained HEAD', () => {
  it('records the HEAD it proved is one of the merged MR commits', async () => {
    const info = await getMergeRequestForBranch('/repo', 'feature', null, null, {
      currentHeadOid: HEAD
    })
    expect(seams.containment).toHaveBeenCalledOnce()
    expect(info?.state).toBe('merged')
    expect(info?.headSha).toBe(MR_HEAD)
    expect(info?.confirmedContainedHeadOid).toBe(HEAD)
  })

  it('hides the merged MR and records nothing when HEAD is not contained', async () => {
    seams.containment.mockResolvedValueOnce('not-contained')
    await expect(
      getMergeRequestForBranch('/repo', 'feature', null, null, { currentHeadOid: HEAD })
    ).resolves.toBeNull()
  })
})
